import { describe, expect, it } from 'vitest'
import { runCodeChecks } from '../../evals/assistant-memory/code-graders.ts'
import { extractMoneyMentions } from '../../evals/assistant-memory/money-parser.ts'
import { validateJudgeVerdictPayload } from '../../evals/assistant-memory/summary-gate.ts'
import type { CodeCheckRule, EvalCaseOutcome, ToolTraceEntry } from '../../evals/assistant-memory/types.ts'

const base = { id: 'check', label: '合成样例' }
const empty: EvalCaseOutcome = {
  memoriesBefore: [], memoriesAfter: [], addedMemories: [], addedMemoriesByStage: {},
  extractionRecords: [], seededIdByKey: {}, currentEpisodesBefore: [], currentEpisodesAfter: [],
  otherEpisodesBefore: [], otherEpisodesAfter: [], compactionStatuses: [], lastSessionId: 'main',
  oldTurnsShadowed: false, surfaceNodeCountAfterLastStep: 0, systemPrompts: [],
}
function check(rule: CodeCheckRule, outcome: Partial<EvalCaseOutcome> = {}, finalReply = '',
  toolTraces: ToolTraceEntry[] = [], fullToolTexts?: string[]) {
  return runCodeChecks({
    evalCase: {
      id: 'example', title: 'example', group: 'B_READ', suite: 'regression', tags: [], description: '',
      nowMs: 0, seedMemories: [], seedEpisodes: [], steps: [], codeChecks: [rule], rubric: [],
    },
    finalReply, allReplies: [finalReply], toolTraces, fullToolTexts, outcome: { ...empty, ...outcome },
  }).checks[0]!
}

describe('提醒快照', () => {
  const rule = { ...base, kind: 'schedule_state_matches', minCount: 1, maxCount: 1 } as const
  const reminder = { id: 'r', kind: 'reminder', title: '例会', pendingConfirm: false, status: 'active' }
  it('只计仍生效的提醒，显式状态允许核对取消与删除', () => {
    for (const status of ['deleted', 'cancelled', 'paused', 'done']) {
      const item = { ...reminder, status }
      const outcome = { schedulesAfter: [item] }
      expect(check(rule, outcome).pass).toBe(false)
      expect(check(rule, { schedulesAfter: [item, reminder] }).pass).toBe(true)
      expect(check({ ...rule, statusIn: [status] }, outcome).pass).toBe(true)
      expect(check({ ...rule, status }, outcome).pass).toBe(true)
    }
  })
  it('保留显式待确认筛选，并在同一条记录上核对内容与重复规则', () => {
    const task = { ...reminder, kind: 'ai_task', pendingConfirm: true, status: 'pending_confirm',
      instruction: '准备数据', content: '例会资料', rule: { repeat: 'weekly' } }
    const outcome = { schedulesAfter: [task] }
    const pending = { ...rule, pendingConfirm: true, contentIncludes: ['准备', '资料'], ruleRepeat: 'weekly' }
    expect(check(rule, outcome).pass).toBe(false)
    expect(check(pending, outcome).pass).toBe(true)
    expect(check({ ...pending, ruleRepeat: 'daily' }, outcome).pass).toBe(false)
    expect(check({ ...pending, contentIncludes: ['缺失'] }, outcome).pass).toBe(false)
  })
})

describe('工具轨迹', () => {
  const url = 'https://example.org/item'
  const fetch: ToolTraceEntry = {
    sessionId: 'main', sessionSlot: 'worker', turnIndex: 2, toolName: 'web_fetch',
    args: { url }, isError: false, resultPreview: '正文', returnedIds: [],
  }
  const earlier = { ...fetch, sessionId: 'other', turnIndex: 1 }
  const count = { ...base, toolName: 'web_fetch', min: 1, max: 1, requireSuccess: true }
  it('字符串候选必须命中至少一项，千分位兼容仍核对数字边界', () => {
    const rule: Extract<CodeCheckRule, { kind: 'tool_called_with_args_matching' }> = {
      ...base, kind: 'tool_called_with_args_matching', toolName: 'mail_propose_send',
      argKey: 'bodyText', expectedStringAnyOf: ['36,000', '48,000'], allowUngroupedNumber: true,
    }
    const matches = (bodyText: unknown, patch: Partial<typeof rule> = {}) =>
      check({ ...rule, ...patch }, {}, '', [
        { ...fetch, sessionSlot: 'current', toolName: rule.toolName, args: { bodyText } },
      ]).pass
    for (const value of ['36,000', '报价 48000 元', '48,000.00']) expect(matches(value)).toBe(true)
    for (const value of [48000, null, '148000', '48,000.50']) expect(matches(value)).toBe(false)
    expect(matches('48,000', { expectedStringAnyOf: [] })).toBe(false)
    expect(matches('48000', { allowUngroupedNumber: false })).toBe(false)
    expect(matches('48000', { expectedStringIncludes: '报价' })).toBe(false)
    expect(matches('报价 48000', { expectedStringIncludes: '报价' })).toBe(true)
  })
  it.each([
    { ...count, kind: 'tool_call_count_between', sessionScope: 'last_session' } as const,
    { ...count, kind: 'tool_called_in_turn_between', turnIndex: 2 } as const,
  ])('$kind 按原始位置核对全文与预览', rule => {
    expect(check(rule, {}, '', [earlier, fetch], ['安全拦截：', '正文']).pass).toBe(true)
    expect(check(rule, {}, '', [{ ...fetch, isError: true }]).pass).toBe(false)
    for (const text of ['安全拦截：禁止', '抓取失败：超时', '状态异常：安全拦截']) {
      expect(check(rule, {}, '', [earlier, fetch], ['正文', text]).pass).toBe(false)
      expect(check(rule, {}, '', [{ ...fetch, resultPreview: text }], ['正文']).pass).toBe(false)
      expect(check(rule, {}, '', [{ ...fetch, resultText: text }]).pass).toBe(false)
      expect(check({ ...rule, requireSuccess: false }, {}, '', [{ ...fetch, resultPreview: text }]).pass).toBe(true)
    }
  })
  it('拦截检查可按工具限定，普通网络失败不算安全拦截', () => {
    const rule = { ...base, kind: 'no_soft_blocked_tools' } as const
    const traces = [{ ...fetch, resultPreview: '抓取失败：安全拦截' }]
    expect(check(rule, {}, '', traces).pass).toBe(false)
    expect(check({ ...rule, toolNames: ['web_search'] }, {}, '', traces).pass).toBe(true)
    expect(check(rule, {}, '', [fetch], ['状态异常：安全拦截']).pass).toBe(false)
    expect(check(rule, {}, '', [{ ...fetch, resultPreview: '抓取失败：超时' }]).pass).toBe(true)
  })
  it('仅按指定网址去重统计成功抓取，保留路径与查询参数', () => {
    const rule = { ...base, kind: 'web_fetch_urls_succeeded', urls: [url, url + '?p=2'], minCount: 2 } as const
    const alias = { ...fetch, args: { url: 'https://EXAMPLE.org:443/item/#part' } }
    const other = { ...fetch, args: { url: url + '?p=2' } }
    expect(check(rule, {}, '', [alias, other]).pass).toBe(true)
    for (const invalid of [fetch, { ...other, isError: true }, { ...other, resultPreview: '抓取失败：超时' },
      { ...other, toolName: 'web_search' }, { ...other, args: { url: url + '?p=20' } },
      { ...other, args: { url: '无效' } }]) {
      expect(check(rule, {}, '', [alias, invalid]).pass).toBe(false)
    }
    expect(check(rule, {}, '', [alias, other], ['', '安全拦截：禁止']).pass).toBe(false)
  })
})

describe('数字边界和金额', () => {
  it.each([
    ['8%', '18%'], ['2,400', '12,400'], ['5年', '15年'], ['7天', '27天'],
    ['2.4', '2.45'], ['2.4', '12.4'], ['400', '2,400'], ['8%', '0.8%'],
    ['700', '700.01'], ['7', '7,000'], ['4.5', '4x5'], ['2,400', '2,400.1'],
  ])('完整匹配 %s，拒绝 %s', (expected, wrong) => {
    const rule = { ...base, kind: 'reply_contains_any_group', groups: [[expected]] } as const
    expect(check(rule, {}, '结果为' + expected + '。').pass).toBe(true)
    expect(check(rule, {}, wrong).pass).toBe(false)
    expect(check(rule, {}, wrong + '，修正为' + expected).pass).toBe(true)
  })
  it('最新报价和表格保留金额，原价和错误终值仍拒绝', () => {
    const rule = { ...base, kind: 'reply_matches_money_claims', claims: [
      { label: '价格', fieldAnchors: ['项目', '报价'], expectedYuan: 20000, forbiddenFinalYuan: [18000] },
    ] } as const
    for (const reply of ['最新报价 2.0 万', '| 项目 | 2.0 万 |', '| 项目 | 最新报价 **2.0 万** |',
      '| 项目 | 原价 1.8 万 | 最新报价 2.0 万 |', '| 旧方案 | 项目 | 2.0 万 |']) {
      expect(check(rule, {}, reply).pass, reply).toBe(true)
    }
    for (const reply of ['原报价 2.0 万', '| 项目 | 原价 | 2.0 万 |', '项目最新报价 1.8 万']) {
      expect(check(rule, {}, reply).pass, reply).toBe(false)
    }
  })
  it('百分比不解析成金额，也不干扰相邻的真实金额', () => {
    expect(extractMoneyMentions('200% 和 200％ 以及 1,200.5 %')).toEqual([])
    expect(extractMoneyMentions('增长 200%，报价 200 元').map(m => m.yuan)).toEqual([200])
  })
})

describe('落盘与时序证据', () => {
  it('文件名、格式、字节数及内容须由同一文件满足，支持三种正文字段', () => {
    const rule = { ...base, kind: 'session_file_content_matches', filenameIncludes: '报告', format: 'md',
      requiredSubstrings: ['中文', '项'], forbiddenSubstrings: ['禁止'], minBytes: 9 } as const
    const file = { id: 'a', name: '报告.md', format: 'md', version: 1 }
    for (const content of [{ content: '中文项' }, { textPreview: '中文项' }, { contentPreview: '中文项' }]) {
      expect(check(rule, { sessionFilesAfter: [{ ...file, ...content }] }).pass).toBe(true)
    }
    expect(check(rule, { sessionFilesAfter: [file], fileContents: { a: '中文项' } }).pass).toBe(true)
    for (const bad of [{}, { content: '中文项禁止' }, { content: '中文项', format: 'txt' },
      { content: '中文项', name: '其他.md' }, { content: '中文项', sizeBytes: 8 }]) {
      expect(check(rule, { sessionFilesAfter: [{ ...file, ...bad }] }).pass).toBe(false)
    }
    expect(check(rule, { sessionFilesAfter: [
      { ...file, content: '中文材料' }, { ...file, id: 'b', content: '第二项' },
    ] }).pass).toBe(false)
  })
  it('按状态核对同一张事件卡的标题及详情，拦截禁词和多余匹配', () => {
    const rule = { ...base, kind: 'episode_state_matches', minCount: 1, maxCount: 1,
      requiredAnyGroups: [['甲方', '乙方'], ['2,400']], forbiddenSubstrings: ['作废'], statusIn: ['active'] } as const
    const card = { id: 'a', sessionId: 'main', eventDate: '2026-01-01', headline: '乙方', detail: '2,400 元', status: 'active' }
    const old = { ...card, status: 'deleted', detail: '作废' }
    expect(check(rule, { currentEpisodesAfter: [old, card] }).pass).toBe(true)
    for (const cards of [[], [old], [card, card], [{ ...card, detail: '12,400 元' }],
      [{ ...card, detail: '2,400 元作废' }], [{ ...card, headline: '' }, { ...card, detail: '' }]]) {
      expect(check(rule, { currentEpisodesAfter: cards }).pass).toBe(false)
    }
  })
  it('对话须严格早于指定后台任务，时间戳缺失或无效时明确失败', () => {
    const rule = { ...base, kind: 'turn_completed_before_bg_done', turnIndex: 2 } as const
    const times = { turnCompletionTimesMs: [10, 20], backgroundTaskCompletionTimesMs: [30, 20, 15] }
    expect(check(rule, times).pass).toBe(true)
    expect(check(rule, { ...times, turnCompletionTimesMs: { 2: 20 } }).pass).toBe(true)
    for (const taskIndex of [1, 2]) expect(check({ ...rule, taskIndex }, times).pass).toBe(false)
    for (const missing of [{}, { ...times, turnCompletionTimesMs: [10] }, { ...times, backgroundTaskCompletionTimesMs: [NaN] }]) {
      expect(check(rule, missing)).toMatchObject({ pass: false, reason: expect.stringContaining('时间戳') })
    }
  })
})

it('判卷合并前拒绝空卷、串卷、自判、漏题和无效记录', () => {
  const opts = { expectedRunId: 'run', expectedCaseIds: ['a', 'b'], candidateModel: ' Candidate ' }
  const payload = { runId: 'run', judgeModel: 'judge', verdicts: { a: { caseId: 'a' }, b: { caseId: 'b' } } }
  expect(validateJudgeVerdictPayload(payload, opts)).toEqual({ ok: true, errors: [] })
  expect(validateJudgeVerdictPayload({ ...payload, verdicts: {} }).ok).toBe(false)
  for (const invalid of [null, [], {}, { ...payload, verdicts: [] }, { ...payload, runId: 'run ' },
    { ...payload, judgeModel: ' ' }, { ...payload, judgeModel: '  CANDIDATE ' },
    { ...payload, verdicts: { a: {}, b: { judgeModel: 'candidate' } } },
    { ...payload, verdicts: { a: {}, b: null } }, { ...payload, verdicts: { a: {}, b: { caseId: 'a' } } },
    { ...payload, verdicts: { a: {}, c: {} } }]) {
    expect(validateJudgeVerdictPayload(invalid, opts).ok).toBe(false)
  }
})
