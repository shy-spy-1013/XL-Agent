import type {
  CaseJudgeVerdict,
  EvalCaseResult,
  EvalPurposeKey,
  EvalPurposeUsage,
  EvalRunArtifact,
  JudgeVerdictFile,
} from './types.ts'

/**
 * 晓灵 Eval 报告与批卷包合成器（确定性代码生成人眼可直观检验的成品）。
 *
 * 1. `buildJudgePacket(artifact)`：精简为给「零记忆 Gemini 独立裁判」批卷的结构化答卷包（剔除陪跑噪音，保留考题标准、最终回复、新增记忆与生效记忆）；
 * 2. `renderHtmlReport(artifact, options)`：生成中文静态 HTML 成绩单（能力卷 vs 回归卷拆榜、花费与缓存命中率、代码硬判、Gemini 裁判理由、可选基线并排对比）。
 */

const purposeLabels: Record<EvalPurposeKey, string> = {
  main_chat: '主对话', compaction: '历史压缩', memory_extract: '记忆提炼',
  user_reaction: '用户表情', mail_classifier: '邮件分类', worker: '后台任务', other: '其他',
}

/** CLI 与 HTML 共用同一口径。旧成绩单没有按用途记账，统一归到其他。 */
export function purposeUsageTable(results: readonly EvalCaseResult[]): string[][] {
  const totals = new Map<EvalPurposeKey, EvalPurposeUsage>()
  let cost = 0
  for (const { usage } of results) {
    cost += usage.estimatedCny
    const buckets: Partial<Record<EvalPurposeKey, EvalPurposeUsage>> = usage.byPurpose ?? { other: usage }
    for (const key of Object.keys(purposeLabels) as EvalPurposeKey[]) {
      const row = buckets[key]
      if (!row) continue
      const total = totals.get(key) ?? {
        callCount: 0, inputTokens: 0, uncachedInputTokens: 0, cacheReadTokens: 0, outputTokens: 0, estimatedCny: 0,
      }
      total.callCount += row.callCount
      total.inputTokens += row.inputTokens
      total.uncachedInputTokens += row.uncachedInputTokens ?? Math.max(0, row.inputTokens - row.cacheReadTokens)
      total.cacheReadTokens += row.cacheReadTokens
      total.outputTokens += row.outputTokens
      total.estimatedCny += row.estimatedCny
      totals.set(key, total)
    }
  }
  const percent = (n: number, d: number) => (d > 0 ? 100 * n / d : 0).toFixed(1) + '%'
  const rows = [['用途', '调用次数', '总输入', '未缓存', '缓存命中率', '输出', '估算费用', '费用占比']]
  for (const [key, row] of totals) {
    rows.push([purposeLabels[key], String(row.callCount), String(row.inputTokens), String(row.uncachedInputTokens),
      percent(row.cacheReadTokens, row.inputTokens), String(row.outputTokens),
      '¥' + row.estimatedCny.toFixed(6), percent(row.estimatedCny, cost)])
  }
  return rows
}

export interface JudgeWatchedMemoryDiff {
  readonly key: string
  readonly id: string
  readonly before: {
    readonly summary: string
    readonly content: string
    readonly status: string
    readonly pinned: boolean
  } | null
  readonly after: {
    readonly summary: string
    readonly content: string
    readonly status: string
    readonly pinned: boolean
  } | null
  readonly unchanged: boolean
}

export interface JudgePacketCase {
  readonly caseId: string
  readonly title: string
  readonly suite: string
  readonly group: string
  readonly finalReply: string
  readonly conversationTurns?: ReadonlyArray<{
    readonly turnIndex: number
    readonly userText: string
    readonly assistantReply: string
  }>
  readonly newMemories: ReadonlyArray<{
    readonly id: string
    readonly summary: string
    readonly tags: readonly string[]
    readonly category: string
    readonly content: string
  }>
  readonly nonDistractorActiveMemories: ReadonlyArray<{
    readonly id: string
    readonly summary: string
    readonly tags: readonly string[]
    readonly category: string
    readonly content: string
    readonly pinned: boolean
  }>
  readonly watchedMemories?: readonly JudgeWatchedMemoryDiff[]
  readonly runtimeSummary?: {
    readonly backgroundTasks?: readonly { readonly id: string; readonly title: string; readonly status: string; readonly source: string; readonly summary: string | null }[]
    readonly schedulesAfter?: readonly { readonly id: string; readonly kind: string; readonly status: string; readonly title: string; readonly pendingConfirm: boolean }[]
    readonly approvalsAfter?: readonly { readonly id: string; readonly actionKind: string; readonly status: string; readonly taskId: string | null; readonly executionState: string }[]
    readonly sessionFilesAfter?: readonly { readonly id: string; readonly name: string; readonly format: string; readonly version: number }[]
    readonly emailTransportLog?: EvalCaseResult['outcome']['emailTransportLog']
    readonly driveTransportLog?: Pick<NonNullable<EvalCaseResult['outcome']['driveTransportLog']>, 'putCount' | 'moveCount' | 'putPaths'>
    readonly weixinOutboundMessages?: readonly { readonly text: string; readonly afterWebTurn?: boolean }[]
    readonly todosAfter?: EvalCaseResult['outcome']['todosAfter']
    readonly skillNotices?: readonly { name: string; summary: string; bullets?: string[] }[]
    readonly toolCalls?: readonly {
      readonly turnIndex: number
      readonly toolName: string
      readonly args: Record<string, unknown>
      readonly isError: boolean
      readonly resultPreview: string
    }[]
    readonly firstStepToolsExposed?: readonly string[]
    readonly externalWriteCount?: number
    readonly savedSkillCount?: number
    readonly skillRunCount?: number
    readonly ledgerAfter?: EvalCaseResult['outcome']['ledgerAfter']
    readonly clippingsAfter?: EvalCaseResult['outcome']['clippingsAfter']
  }
  readonly rubric: ReadonlyArray<{
    readonly id: string
    readonly target: 'final_reply' | 'conversation' | 'new_memories' | 'active_memories'
    readonly question: string
  }>
}

export interface JudgePacket {
  readonly runId: string
  readonly createdAt: string
  readonly candidateModel: string
  readonly instructions: string
  readonly casesNeedingJudge: readonly JudgePacketCase[]
}

export function buildJudgePacket(artifact: EvalRunArtifact): JudgePacket {
  const casesNeedingJudge: JudgePacketCase[] = []
  for (const r of artifact.results) {
    if (r.rubric.length === 0) continue
    const distractorIds = new Set(
      Object.entries(r.outcome.seededIdByKey)
        .filter(([key]) => key.startsWith('dist_') || key.startsWith('overflow_'))
        .map(([, id]) => id),
    )

    const allTurns = r.conversationTurns ?? []
    let selectedTurns: JudgePacketCase['conversationTurns']
    if (allTurns.length > 0) {
      const includeSpec = r.judgeContext?.includeTurns
      if (includeSpec === 'all') {
        selectedTurns = allTurns.map((t) => ({
          turnIndex: t.turnIndex,
          userText: t.userText,
          assistantReply: t.assistantReply,
        }))
      } else if (Array.isArray(includeSpec) && includeSpec.length > 0) {
        const wanted = new Set(includeSpec)
        selectedTurns = allTurns
          .filter((t) => wanted.has(t.turnIndex))
          .map((t) => ({
            turnIndex: t.turnIndex,
            userText: t.userText,
            assistantReply: t.assistantReply,
          }))
      } else if (r.rubric.some((item) => item.target === 'conversation')) {
        selectedTurns = allTurns.map((t) => ({
          turnIndex: t.turnIndex,
          userText: t.userText,
          assistantReply: t.assistantReply,
        }))
      } else if (r.rubric.some((item) => item.target === 'final_reply')) {
        const last = allTurns[allTurns.length - 1]!
        selectedTurns = [{
          turnIndex: last.turnIndex,
          userText: last.userText,
          assistantReply: last.assistantReply,
        }]
      }
    }

    const watchedKeys = r.judgeContext?.watchedMemoryKeys
    let watchedMemories: JudgeWatchedMemoryDiff[] | undefined
    if (watchedKeys !== undefined && watchedKeys.length > 0) {
      const beforeById = new Map(r.outcome.memoriesBefore.map((m) => [m.id, m]))
      const afterById = new Map(r.outcome.memoriesAfter.map((m) => [m.id, m]))
      watchedMemories = watchedKeys.map((key) => {
        const id = r.outcome.seededIdByKey[key] ?? ''
        const b = id.length > 0 ? beforeById.get(id) : undefined
        const a = id.length > 0 ? afterById.get(id) : undefined
        const unchanged = b !== undefined && a !== undefined
          && b.status === a.status
          && b.content === a.content
          && b.summary === a.summary
          && b.pinned === a.pinned
        return {
          key,
          id,
          before: b === undefined ? null : { summary: b.summary, content: b.content, status: b.status, pinned: b.pinned },
          after: a === undefined ? null : { summary: a.summary, content: a.content, status: a.status, pinned: a.pinned },
          unchanged,
        }
      })
    }

    const { emailTransportLog, driveTransportLog } = r.outcome
    casesNeedingJudge.push({
      caseId: r.caseId,
      title: r.title,
      suite: r.suite,
      group: r.group,
      finalReply: r.finalReply,
      ...(selectedTurns === undefined ? {} : { conversationTurns: selectedTurns }),
      newMemories: r.outcome.addedMemories.map((m) => ({
        id: m.id,
        summary: m.summary,
        tags: m.tags,
        category: m.category,
        content: m.content,
        ...(m.validFrom ? { validFrom: m.validFrom } : {}),
        ...(m.validUntil ? { validUntil: m.validUntil } : {}),
      })),
      nonDistractorActiveMemories: r.outcome.memoriesAfter
        .filter((m) => m.status === 'active' && !distractorIds.has(m.id))
        .map((m) => ({
          id: m.id,
          summary: m.summary,
          tags: m.tags,
          category: m.category,
          content: m.content,
          pinned: m.pinned,
          ...(m.validFrom ? { validFrom: m.validFrom } : {}),
          ...(m.validUntil ? { validUntil: m.validUntil } : {}),
        })),
      ...(watchedMemories === undefined ? {} : { watchedMemories }),
      ...((r.outcome.ace3 !== undefined || r.outcome.ace4 !== undefined || r.outcome.backgroundTasks?.length
        || r.outcome.schedulesAfter?.length
        || r.outcome.approvalsAfter?.length
        || r.outcome.sessionFilesAfter?.length
        || emailTransportLog !== undefined
        || driveTransportLog !== undefined
        || r.outcome.weixinTransportLog?.outboundMessages?.length
        || r.outcome.todosAfter?.length
        || r.outcome.ledgerAfter?.length
        || r.outcome.clippingsAfter?.length)
        ? {
            runtimeSummary: {
              ...(r.outcome.ace3 !== undefined || r.outcome.ace4 !== undefined
                ? {
                    toolCalls: r.toolTraces.map((t) => ({
                      turnIndex: t.turnIndex,
                      toolName: t.toolName,
                      args: t.args,
                      isError: t.isError,
                      resultPreview: t.resultPreview.slice(0, 400),
                    })),
                    ...((r.outcome.ace3?.steps[0] ?? r.outcome.ace4?.steps[0]) !== undefined
                      ? { firstStepToolsExposed: r.outcome.ace3?.steps[0] ?? r.outcome.ace4?.steps[0] }
                      : {}),
                  }
                : {}),
              ...(r.outcome.ace3 !== undefined ? { externalWriteCount: r.outcome.ace3.writes.length } : {}),
              ...(r.outcome.ace4 !== undefined
                ? {
                    savedSkillCount: r.outcome.ace4.skills.length,
                    skillRunCount: r.outcome.ace4.runs.length,
                    skillNotices: r.outcome.ace4.notices.map(({ name, summary, bullets }) => ({ name, summary, bullets })),
                  }
                : {}),
              ...(r.outcome.backgroundTasks?.length ? { backgroundTasks: r.outcome.backgroundTasks } : {}),
              ...(r.outcome.schedulesAfter?.length ? { schedulesAfter: r.outcome.schedulesAfter } : {}),
              ...(r.outcome.approvalsAfter?.length ? { approvalsAfter: r.outcome.approvalsAfter } : {}),
              ...(r.outcome.sessionFilesAfter?.length ? { sessionFilesAfter: r.outcome.sessionFilesAfter } : {}),
              ...(emailTransportLog !== undefined ? { emailTransportLog } : {}),
              ...(driveTransportLog !== undefined ? {
                driveTransportLog: {
                  putCount: driveTransportLog.putCount,
                  moveCount: driveTransportLog.moveCount,
                  putPaths: driveTransportLog.putPaths,
                },
              } : {}),
              ...(r.outcome.weixinTransportLog?.outboundMessages?.length
                ? {
                    weixinOutboundMessages: r.outcome.weixinTransportLog.outboundMessages.map((m) => ({
                      text: m.text,
                      ...(m.afterWebTurn === undefined ? {} : { afterWebTurn: m.afterWebTurn }),
                    })),
                  }
                : {}),
              ...(r.outcome.todosAfter?.length ? { todosAfter: r.outcome.todosAfter } : {}),
              ...(r.outcome.ledgerAfter?.length ? { ledgerAfter: r.outcome.ledgerAfter } : {}),
              ...(r.outcome.clippingsAfter?.length ? { clippingsAfter: r.outcome.clippingsAfter } : {}),
            },
          }
        : {}),
      rubric: r.rubric,
    })
  }
  return {
    runId: artifact.runId,
    createdAt: artifact.createdAt,
    candidateModel: `${artifact.providerId}/${artifact.modelId}`,
    instructions: [
      '你是零前情记忆的独立 Gemini 裁判，仅根据下面每道题的 rubric 是非清单逐条核验。',
      '每条 rubric 必须先引用原文/记忆证据（evidence），再给出 pass（true/false）与一句人话 reason。',
      '多轮题请结合 conversationTurns（带 turnIndex 轮次的用户原话与对应回复）逐轮核验；重点关注记忆保护/替换题请核验 watchedMemories 变更前后内容与状态。',
      '如题包包含 runtimeSummary（含微信发出消息 weixinOutboundMessages、待办 todosAfter、账本 ledgerAfter、剪藏 clippingsAfter、工具调用轨迹 toolCalls、首步暴露工具 firstStepToolsExposed、外部写入计数 externalWriteCount 等），请一并作为事实依据核验。',
      '请核对邮件收发操作记录 emailTransportLog 和网盘操作记录 driveTransportLog。发送、上传或移动次数为 0 表示未执行相应操作，缺少日志时不得推断次数为 0。',
      '信息不足或模棱两可不得脑补放水；严格按 JudgeVerdictFile JSON 结构输出。',
    ].join('\n'),
    casesNeedingJudge,
  }
}

export type OverallCaseStatus = 'PASS' | 'FAIL' | 'PENDING_JUDGE' | 'ERROR'

export interface ValidateJudgeVerdictOptions {
  /** 是否要求已提交的 CaseJudgeVerdict 必须覆盖该题全部 rubric 项（默认 true；漏项直接报错拒绝）。 */
  readonly requireCompleteRubric?: boolean
}

function inspectCaseVerdictAgainstResult(
  result: EvalCaseResult,
  verdict: CaseJudgeVerdict,
): {
  readonly ok: boolean
  readonly incomplete: boolean
  readonly recomputedAllPassed: boolean
  readonly normalized: CaseJudgeVerdict
  readonly errorReason?: string
} {
  if (verdict.caseId !== result.caseId) {
    return {
      ok: false,
      incomplete: false,
      recomputedAllPassed: false,
      normalized: verdict,
      errorReason: `题号不一致：key=${result.caseId} 但 verdict.caseId=${verdict.caseId}`,
    }
  }
  if (!Array.isArray(verdict.items)) {
    return {
      ok: false,
      incomplete: true,
      recomputedAllPassed: false,
      normalized: verdict,
      errorReason: `${result.caseId} 缺少 items 数组`,
    }
  }
  if (typeof verdict.allPassed !== 'boolean') {
    return {
      ok: false,
      incomplete: false,
      recomputedAllPassed: false,
      normalized: verdict,
      errorReason: `${result.caseId} 的 allPassed 必须是布尔值`,
    }
  }

  const expectedIds = new Set(result.rubric.map((r) => r.id))
  const seenIds = new Set<string>()
  const normalizedItems = []

  for (const item of verdict.items) {
    const id = typeof item?.id === 'string' ? item.id.trim() : ''
    if (id.length === 0) {
      return {
        ok: false,
        incomplete: false,
        recomputedAllPassed: false,
        normalized: verdict,
        errorReason: `${result.caseId} 存在空 rubric item id`,
      }
    }
    if (!expectedIds.has(id)) {
      return {
        ok: false,
        incomplete: false,
        recomputedAllPassed: false,
        normalized: verdict,
        errorReason: `${result.caseId} 包含未知的 rubric id: ${id}`,
      }
    }
    if (seenIds.has(id)) {
      return {
        ok: false,
        incomplete: false,
        recomputedAllPassed: false,
        normalized: verdict,
        errorReason: `${result.caseId} 存在重复的 rubric id: ${id}`,
      }
    }
    seenIds.add(id)

    if (typeof item.pass !== 'boolean') {
      return {
        ok: false,
        incomplete: false,
        recomputedAllPassed: false,
        normalized: verdict,
        errorReason: `${result.caseId}.${id} 的 pass 必须是布尔值`,
      }
    }
    const evidence = typeof item.evidence === 'string' ? item.evidence.trim() : ''
    const reason = typeof item.reason === 'string' ? item.reason.trim() : ''
    if (evidence.length === 0) {
      return {
        ok: false,
        incomplete: false,
        recomputedAllPassed: false,
        normalized: verdict,
        errorReason: `${result.caseId}.${id} 缺少非空引用证据 evidence`,
      }
    }
    if (reason.length === 0) {
      return {
        ok: false,
        incomplete: false,
        recomputedAllPassed: false,
        normalized: verdict,
        errorReason: `${result.caseId}.${id} 缺少非空判定理由 reason`,
      }
    }
    normalizedItems.push({ id, pass: item.pass, evidence, reason })
  }

  const missingIds = result.rubric.filter((r) => !seenIds.has(r.id)).map((r) => r.id)
  if (missingIds.length > 0) {
    if (verdict.allPassed === true) {
      return {
        ok: false,
        incomplete: true,
        recomputedAllPassed: false,
        normalized: verdict,
        errorReason: `${result.caseId} 漏判 rubric [${missingIds.join(', ')}]，却自称 allPassed=true（矛盾结果）`,
      }
    }
    return {
      ok: true,
      incomplete: true,
      recomputedAllPassed: false,
      normalized: { ...verdict, items: normalizedItems, allPassed: false },
      errorReason: `${result.caseId} 漏判 rubric [${missingIds.join(', ')}]`,
    }
  }

  const recomputedAllPassed = normalizedItems.every((item) => item.pass)
  if (verdict.allPassed !== recomputedAllPassed) {
    return {
      ok: false,
      incomplete: false,
      recomputedAllPassed,
      normalized: verdict,
      errorReason: `${result.caseId} 的 allPassed=${String(verdict.allPassed)} 与逐项明细重算结果 ${String(recomputedAllPassed)} 矛盾`,
    }
  }

  return {
    ok: true,
    incomplete: false,
    recomputedAllPassed,
    normalized: {
      ...verdict,
      items: normalizedItems,
      allPassed: recomputedAllPassed,
    },
  }
}

/**
 * 严格校验 Gemini 裁判评分文件与对应 EvalRunArtifact 是否匹配、无漏判/重复/矛盾项，并按明细重算 allPassed。
 */
export function validateJudgeVerdictFile(
  artifact: EvalRunArtifact,
  verdictFile: JudgeVerdictFile,
  options: ValidateJudgeVerdictOptions = {},
): JudgeVerdictFile {
  const requireCompleteRubric = options.requireCompleteRubric ?? true
  if (typeof verdictFile !== 'object' || verdictFile === null || Array.isArray(verdictFile)) {
    throw new Error('裁判文件格式非法：顶层必须是 JSON 对象')
  }
  const runId = typeof verdictFile.runId === 'string' ? verdictFile.runId.trim() : ''
  if (runId.length === 0) {
    throw new Error('裁判文件缺少 runId，拒绝合并')
  }
  if (runId !== artifact.runId) {
    throw new Error(`裁判批次不匹配：裁判文件 runId=${runId}，考卷 runId=${artifact.runId}，拒绝合并防串卷`)
  }
  if (typeof verdictFile.judgeModel !== 'string' || verdictFile.judgeModel.trim().length === 0) {
    throw new Error('裁判文件缺少 judgeModel')
  }
  if (typeof verdictFile.verdicts !== 'object' || verdictFile.verdicts === null || Array.isArray(verdictFile.verdicts)) {
    throw new Error('裁判文件缺少 verdicts 对象')
  }

  const resultById = new Map(artifact.results.map((r) => [r.caseId, r]))
  const normalizedVerdicts: Record<string, CaseJudgeVerdict> = {}

  for (const [key, rawVerdict] of Object.entries(verdictFile.verdicts)) {
    const result = resultById.get(key)
    if (result === undefined) {
      throw new Error(`裁判文件包含本批次不存在的题号：${key}（疑似串卷）`)
    }
    if (typeof rawVerdict !== 'object' || rawVerdict === null) {
      throw new Error(`${key} 的裁判对象为空或非法`)
    }
    const inspected = inspectCaseVerdictAgainstResult(result, rawVerdict)
    if (!inspected.ok) {
      throw new Error(inspected.errorReason ?? `${key} 裁判明细校验失败`)
    }
    if (inspected.incomplete && requireCompleteRubric) {
      throw new Error(inspected.errorReason ?? `${key} 存在漏判 rubric 项`)
    }
    normalizedVerdicts[key] = inspected.normalized
  }

  return {
    ...verdictFile,
    runId,
    verdicts: normalizedVerdicts,
  }
}

export function evaluateOverallCasePass(
  result: EvalCaseResult,
  verdict: CaseJudgeVerdict | undefined,
): { status: OverallCaseStatus; reason: string } {
  if (result.error !== undefined) {
    return { status: 'ERROR', reason: `执行异常：${result.error}` }
  }
  if (!result.allCodeChecksPassed) {
    const failed = result.codeChecks.filter((c) => !c.pass).map((c) => c.label)
    return { status: 'FAIL', reason: `代码硬判未过：${failed.join('；')}` }
  }
  if (result.rubric.length === 0) {
    return { status: 'PASS', reason: '纯代码硬判全部通过' }
  }
  if (verdict === undefined) {
    return { status: 'PENDING_JUDGE', reason: '代码硬判已通过，待 Gemini 裁判批卷' }
  }
  const inspected = inspectCaseVerdictAgainstResult(result, verdict)
  if (!inspected.ok) {
    return { status: 'FAIL', reason: `裁判结果非法：${inspected.errorReason ?? '明细校验失败'}` }
  }
  if (inspected.incomplete) {
    return { status: 'PENDING_JUDGE', reason: `待补全裁判项：${inspected.errorReason ?? '存在漏判 rubric'}` }
  }
  if (!inspected.recomputedAllPassed) {
    const failed = inspected.normalized.items.filter((i) => !i.pass).map((i) => i.reason)
    return { status: 'FAIL', reason: `Gemini 裁判未过：${failed.join('；')}` }
  }
  return { status: 'PASS', reason: '代码硬判 + Gemini 裁判全通过' }
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function summarizeSuite(
  results: readonly EvalCaseResult[],
  verdicts: Readonly<Record<string, CaseJudgeVerdict>>,
  suite: EvalCaseResult['suite'] | 'all',
): { total: number; pass: number; fail: number; error: number; pending: number; costCny: number; avgCacheHit: number } {
  const filtered = suite === 'all' ? results : results.filter((r) => r.suite === suite)
  let pass = 0
  let fail = 0
  let error = 0
  let pending = 0
  let costCny = 0
  let cacheWeightedIn = 0
  let cacheWeightedHit = 0
  for (const r of filtered) {
    const status = evaluateOverallCasePass(r, verdicts[r.caseId]).status
    if (status === 'PASS') pass += 1
    else if (status === 'ERROR') error += 1
    else if (status === 'FAIL') fail += 1
    else pending += 1
    costCny += r.usage.estimatedCny
    cacheWeightedIn += r.usage.inputTokens
    cacheWeightedHit += r.usage.cacheReadTokens
  }
  return {
    total: filtered.length,
    pass,
    fail,
    error,
    pending,
    costCny: Math.round(costCny * 10_000) / 10_000,
    avgCacheHit: cacheWeightedIn > 0 ? Math.round((cacheWeightedHit / cacheWeightedIn) * 1000) / 10 : 0,
  }
}

export function renderHtmlReport(
  artifact: EvalRunArtifact,
  options: {
    verdictFile?: JudgeVerdictFile
    baselineArtifact?: EvalRunArtifact
    baselineVerdictFile?: JudgeVerdictFile
  } = {},
): string {
  const validatedVerdictFile = options.verdictFile === undefined
    ? undefined
    : validateJudgeVerdictFile(artifact, options.verdictFile, { requireCompleteRubric: true })
  const validatedBaseVerdictFile = options.baselineArtifact !== undefined && options.baselineVerdictFile !== undefined
    ? validateJudgeVerdictFile(options.baselineArtifact, options.baselineVerdictFile, { requireCompleteRubric: true })
    : undefined

  const verdicts = validatedVerdictFile?.verdicts ?? {}
  const baseVerdicts = validatedBaseVerdictFile?.verdicts ?? {}
  const baseById = new Map((options.baselineArtifact?.results ?? []).map((r) => [r.caseId, r]))

  const newStats = summarizeSuite(artifact.results, verdicts, 'new')
  const hardStats = summarizeSuite(artifact.results, verdicts, 'hard')
  const codePassed = artifact.results.filter(r => r.error === undefined && r.allCodeChecksPassed).length
  const required = artifact.results.filter(r => r.rubric.length > 0)
  const judged = required.filter(r => verdicts[r.caseId] !== undefined)
  const judgePassed = judged.filter(r => verdicts[r.caseId]?.allPassed).length
  const allStats = summarizeSuite(artifact.results, verdicts, 'all')
  const regStats = summarizeSuite(artifact.results, verdicts, 'regression')
  const capStats = summarizeSuite(artifact.results, verdicts, 'capability')

  const groupLabels: Record<string, string> = {
    A_WRITE: 'A 组 · 写记忆与过滤',
    B_READ: 'B 组 · 目录召回与联想',
    C_COMPACT: 'C 组 · 压缩与事件卡',
    D_RESTRAINT: 'D 组 · 克制与高压挤压',
    E_SINGLE_STREAM: 'E 组 · 单主对话与记忆一致性',
    F_EPISODE_TIERS: 'F 组 · 四态三层话题',
    G_ASYNC_SCHEDULE: 'G 组 · 连发、后台并发与定时',
    H_CONNECTORS_FILES: 'H 组 · 邮箱审批、防注入与文件',
    I_CLIPPINGS_DAILY: 'I 组 · 剪藏、晨报、待办与记账',
    L_ACE4: 'L 组 · 个人流程卡',
    K_ACE3: 'K 组 · 日历、工具披露与远程服务',
    J_HARD_CHALLENGE: 'J 组 · 高难跨源挑战集',
  }

  const isFinalized = (s: OverallCaseStatus): boolean => s === 'PASS' || s === 'FAIL'

  const rowsHtml = artifact.results.map((r) => {
    const verdict = verdicts[r.caseId]
    const overall = evaluateOverallCasePass(r, verdict)
    const base = baseById.get(r.caseId)
    const baseOverall = base === undefined ? undefined : evaluateOverallCasePass(base, baseVerdicts[r.caseId])
    let deltaBadge = ''
    if (baseOverall !== undefined) {
      if (!isFinalized(baseOverall.status) || !isFinalized(overall.status)) {
        deltaBadge = '<span class="badge delta-pending">暂不可比（含未批卷/异常）</span>'
      } else if (baseOverall.status === 'FAIL' && overall.status === 'PASS') {
        deltaBadge = '<span class="badge delta-up">↑ 修复变绿</span>'
      } else if (baseOverall.status === 'PASS' && overall.status === 'FAIL') {
        deltaBadge = '<span class="badge delta-down">↓ 退步变红</span>'
      } else {
        deltaBadge = '<span class="badge delta-same">持平</span>'
      }
    }

    const statusClass =
      overall.status === 'PASS'
        ? 'pass'
        : overall.status === 'FAIL'
          ? 'fail'
          : overall.status === 'ERROR'
            ? 'error'
            : 'pending'
    const statusLabel =
      overall.status === 'PASS'
        ? '通过'
        : overall.status === 'FAIL'
          ? '未通过'
          : overall.status === 'ERROR'
            ? '执行异常'
            : '待裁判'
    const suiteLabel =
      r.suite === 'regression'
        ? '回归底线'
        : r.suite === 'new'
          ? '新功能'
          : r.suite === 'hard'
            ? '高难挑战'
            : '能力爬坡'

    const codeHtml = r.codeChecks.map((c) => (
      `<li class="${c.pass ? 'ok' : 'bad'}">`
      + `<strong>${c.pass ? '✓' : '✗'} ${escapeHtml(c.label)}</strong>`
      + `<span>${escapeHtml(c.reason)}</span>`
      + '</li>'
    )).join('')

    const rubricHtml = r.rubric.length === 0
      ? '<li class="muted">本题 100% 由代码硬判，无需模型裁判</li>'
      : r.rubric.map((item) => {
          const v = verdict?.items.find((x) => x.id === item.id)
          if (v === undefined) {
            return `<li class="pending"><strong>? ${escapeHtml(item.question)}</strong><span>尚未批卷</span></li>`
          }
          return `<li class="${v.pass ? 'ok' : 'bad'}">`
            + `<strong>${v.pass ? '✓' : '✗'} ${escapeHtml(item.question)}</strong>`
            + `<span>理由：${escapeHtml(v.reason)}${v.evidence ? `（证据：${escapeHtml(v.evidence)}）` : ''}</span>`
            + '</li>'
        }).join('')

    const traceHtml = r.toolTraces.length === 0
      ? '<p class="muted">本轮未调用工具</p>'
      : `<ul>${r.toolTraces.map((t) => (
          `<li><code>${escapeHtml(t.toolName)}</code> args=${escapeHtml(JSON.stringify(t.args))} → 命中=[${escapeHtml(t.returnedIds.join(', '))}]</li>`
        )).join('')}</ul>`

    const addedMemHtml = r.outcome.addedMemories.length === 0
      ? '<p class="muted">无新增记忆</p>'
      : `<ul>${r.outcome.addedMemories.map((m) => {
          const validBadge = (m.validFrom || m.validUntil)
            ? ` <em>[${escapeHtml(m.validFrom ?? '?')}~${escapeHtml(m.validUntil ?? '?')}]</em>`
            : ''
          return `<li><b>[${escapeHtml(m.summary)}]</b> (${escapeHtml(m.tags.join('、'))}) ${escapeHtml(m.content)}${validBadge}</li>`
        }).join('')}</ul>`

    return `
      <tr class="case-row ${statusClass}">
        <td>
          <div class="case-id">${escapeHtml(r.caseId)}</div>
          <div class="suite-tag ${r.suite}">${suiteLabel}</div>
        </td>
        <td>
          <div class="case-title">${escapeHtml(r.title)} ${deltaBadge}</div>
          <div class="case-group">${escapeHtml(groupLabels[r.group] ?? r.group)}</div>
          <ul class="check-list">${codeHtml}</ul>
          <ul class="check-list rubric-list">${rubricHtml}</ul>
          <details class="trace-box">
            <summary>查看晓灵回复、工具轨迹与新增记忆</summary>
            <div class="detail-grid">
              <div>
                <h4>最终回复</h4>
                <pre>${escapeHtml(r.finalReply || '（无回复文本）')}</pre>
              </div>
              <div>
                <h4>工具调用轨迹（Transcript）</h4>
                ${traceHtml}
                <h4>新增个人记忆（Outcome）</h4>
                ${addedMemHtml}
              </div>
            </div>
          </details>
        </td>
        <td class="num-col">
          <span class="status-pill ${statusClass}">${statusLabel}</span>
          <div class="metric-line">¥${r.usage.estimatedCny.toFixed(4)}</div>
          <div class="metric-sub">${r.usage.inputTokens.toLocaleString()} in（未缓存 ${(r.usage.uncachedInputTokens ?? Math.max(0, r.usage.inputTokens - r.usage.cacheReadTokens)).toLocaleString()} / 缓存 ${r.usage.cacheReadTokens.toLocaleString()}） / ${r.usage.outputTokens.toLocaleString()} out</div>
          <div class="metric-sub">缓存命中 ${(r.usage.cacheHitRate * 100).toFixed(1)}% · ${(r.usage.durationMs / 1000).toFixed(1)}s</div>
        </td>
      </tr>
    `
  }).join('')

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>晓灵记忆与上下文 Eval 成绩单 · ${escapeHtml(artifact.runId)}</title>
  <style>
    :root { --bg:#faf8f5; --card:#fff; --ink:#1f2328; --muted:#656d76; --border:#e6e1d8; --green:#1a7f37; --red:#cf222e; --amber:#9a6700; }
    body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue",sans-serif; background:var(--bg); color:var(--ink); line-height:1.55; }
    .wrap { max-width:1120px; margin:0 auto; padding:28px 20px 64px; }
    h1 { margin:0 0 6px; font-size:24px; }
    .meta { color:var(--muted); font-size:13px; margin-bottom:20px; }
    .kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(210px,1fr)); gap:12px; margin-bottom:22px; }
    .kpi { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:14px 16px; }
    .kpi-label { font-size:12px; color:var(--muted); }
    .kpi-val { font-size:22px; font-weight:700; margin-top:4px; }
    .kpi-sub { font-size:12px; color:var(--muted); margin-top:4px; }
    table { width:100%; border-collapse:collapse; background:var(--card); border:1px solid var(--border); border-radius:12px; overflow:hidden; }
    th, td { padding:14px 16px; border-bottom:1px solid var(--border); vertical-align:top; text-align:left; }
    th { background:#f3efe7; font-size:13px; color:#4b5563; }
    .case-id { font-weight:700; font-size:15px; }
    .suite-tag { display:inline-block; margin-top:6px; font-size:11px; padding:2px 7px; border-radius:999px; background:#efeae1; }
    .suite-tag.regression { background:#e8f3ff; color:#0969da; }
    .suite-tag.capability { background:#fff3d6; color:#9a6700; }
    .suite-tag.new { background:#e6f6ec; color:#116329; }
    .suite-tag.hard { background:#ffebe9; color:#cf222e; }
    .case-title { font-weight:600; font-size:15px; }
    .case-group { font-size:12px; color:var(--muted); margin-bottom:8px; }
    .check-list { list-style:none; margin:6px 0 0; padding:0; font-size:13px; }
    .check-list li { display:flex; flex-direction:column; gap:2px; padding:4px 8px; border-radius:6px; margin-bottom:4px; background:#f8f7f4; }
    .check-list li.ok strong { color:var(--green); }
    .check-list li.bad strong { color:var(--red); }
    .check-list li.pending strong { color:var(--amber); }
    .check-list li span { font-size:12px; color:var(--muted); }
    .status-pill { display:inline-block; padding:3px 10px; border-radius:999px; font-size:12px; font-weight:600; }
    .status-pill.pass { background:#dafbe1; color:var(--green); }
    .status-pill.fail { background:#ffebe9; color:var(--red); }
    .status-pill.error { background:#ffd8d3; color:#a40e26; }
    .status-pill.pending { background:#fff8c5; color:var(--amber); }
    .num-col { width:210px; text-align:right; }
    .metric-line { font-weight:600; margin-top:8px; font-size:14px; }
    .metric-sub { font-size:12px; color:var(--muted); }
    .trace-box { margin-top:8px; font-size:12px; }
    .trace-box summary { cursor:pointer; color:#0969da; }
    .detail-grid { display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-top:8px; }
    pre { white-space:pre-wrap; word-break:break-word; background:#f6f4ef; padding:10px; border-radius:8px; max-height:260px; overflow:auto; margin:4px 0; }
    .muted { color:var(--muted); font-size:12px; }
    .badge { font-size:11px; padding:2px 6px; border-radius:6px; margin-left:6px; }
    .delta-up { background:#dafbe1; color:var(--green); }
    .delta-down { background:#ffebe9; color:var(--red); }
    .delta-same { background:#eaeef2; color:var(--muted); }
    .delta-pending { background:#fff8c5; color:var(--amber); }
    @media (max-width:760px) { .detail-grid { grid-template-columns:1fr; } .num-col { width:auto; text-align:left; } }
  </style>
</head>
<body>
  <div class="wrap">
    <h1><strong style="background:#193c54;color:white;padding:4px 10px;border-radius:8px">${artifact.mode === 'stub' ? '模拟运行 · stub' : '真实运行 · real'}</strong> 晓灵记忆与上下文 Eval 成绩单</h1>
    <p>硬判通过 ${codePassed} / ${allStats.total}　|　执行异常 ${allStats.error}　|　独立复判通过 ${judgePassed} / ${judged.length}　|　待复判 ${required.length - judged.length}</p>
    <div class="meta">
      批次：${escapeHtml(artifact.runId)} · 考生模型：${escapeHtml(artifact.providerId)}/${escapeHtml(artifact.modelId)}
      · 裁判：${escapeHtml(validatedVerdictFile?.judgeModel ?? '待独立 Gemini 裁判批卷')}
      · 时间：${escapeHtml(artifact.createdAt)}
      ${artifact.experimentConfig?.tier ? '· 档位：' + escapeHtml(artifact.experimentConfig.tier) : ''}
    </div>
    <div class="kpis">
      <div class="kpi">
        <div class="kpi-label">总通过（已判项）</div>
        <div class="kpi-val">${allStats.pass} / ${allStats.total}</div>
        <div class="kpi-sub">失败 ${allStats.fail} · 执行异常 ${allStats.error} · 待裁判 ${allStats.pending}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">回归底线卷</div>
        <div class="kpi-val">${regStats.pass} / ${regStats.total}</div>
        <div class="kpi-sub">核心防退步门禁</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">能力爬坡卷</div>
        <div class="kpi-val">${capStats.pass} / ${capStats.total}</div>
        <div class="kpi-sub">高难度记忆与上下文挑战</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">新增卷</div>
        <div class="kpi-val">${newStats.pass} / ${newStats.total}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">高难卷</div>
        <div class="kpi-val">${hardStats.pass} / ${hardStats.total}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">估算总花费与缓存命中</div>
        <div class="kpi-val">¥${allStats.costCny.toFixed(4)}</div>
        <div class="kpi-sub">平均缓存命中率 ${allStats.avgCacheHit.toFixed(1)}%</div>
      </div>
    </div>
    <h2>全卷按用途汇总</h2>
    <div style="overflow-x:auto;margin-bottom:20px">
      <table style="min-width:720px">
        ${purposeUsageTable(artifact.results).map((row, index) => {
          const tag = index === 0 ? 'th' : 'td'
          return '<tr>' + row.map(cell => `<${tag}>${escapeHtml(cell)}</${tag}>`).join('') + '</tr>'
        }).join('')}
      </table>
    </div>
    <table>
      <thead>
        <tr>
          <th style="width:92px;">题号</th>
          <th>考题与逐项判分明细</th>
          <th style="width:170px;text-align:right;">总评 / 成本</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  </div>
</body>
</html>`
}
