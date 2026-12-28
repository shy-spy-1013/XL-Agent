import { checkAce4 } from './ace4-cases.ts'
import { checkAce3 } from './ace3-cases.ts'
import { extractMoneyMentions, type MoneyMention } from './money-parser.ts'
import type {
  CodeCheckResult,
  CodeCheckRule,
  EvalCase,
  EvalCaseOutcome,
  MemorySnapshotItem,
  ToolTraceEntry,
} from './types.ts'

/**
 * 确定性代码硬判器（0 费用、零幻觉）。
 *
 * 只核对数据库真实 Outcome、工具调用 Transcript、目录溢出与回复硬事实，
 * 不替代 Gemini 裁判做开放语义打分。
 */

function scopeToolTraces(
  traces: readonly ToolTraceEntry[],
  scope: 'last_session' | 'all' | undefined,
  lastSessionId: string,
): readonly ToolTraceEntry[] {
  if (scope !== 'last_session') return traces
  return traces.filter((t) => t.sessionId === lastSessionId)
}

const SOFT_BLOCK = /安全拦截[：:]|(?:抓取失败|状态异常)[：:]\s*安全拦截/u
const FETCH_ERROR = /抓取失败[：:]/u

function hasToolMessage(trace: ToolTraceEntry, fullText: string | undefined, pattern: RegExp): boolean {
  return pattern.test(trace.resultPreview) || pattern.test(trace.resultText ?? '') || pattern.test(fullText ?? '')
}

function toolSucceeded(trace: ToolTraceEntry, fullText?: string): boolean {
  return !trace.isError && !hasToolMessage(trace, fullText, SOFT_BLOCK) && !hasToolMessage(trace, fullText, FETCH_ERROR)
}

function normalizedWebUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !URL.canParse(value)) return undefined
  const url = new URL(value)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined
  url.hash = ''
  url.pathname = url.pathname.replace(/\/$/u, '')
  return url.href
}

function containsFact(text: string, pattern: string): boolean {
  const needle = pattern.toLowerCase()
  if (!/^\d|\d$/u.test(needle)) return text.includes(needle)
  const literal = needle.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const left = /^\d/u.test(needle) ? '(?<![\\d.,])' : ''
  const right = /\d$/u.test(needle) ? '(?![\\d.,])' : ''
  // 整数也接受等值的零小数位，但不能截取非零小数的整数部分。
  const zeros = /^\d+(?:,\d{3})*$/u.test(needle) ? '(?:\\.0+)?' : ''
  return new RegExp(left + literal + zeros + right, 'u').test(text)
}

function matchesBodyAlternative(body: string, term: string): boolean {
  const needle = term.normalize('NFKC').replace(/\s+/gu, '')
  // 整点不能截取其他时刻中的片段，例如“二十点”“十点半”。
  if (/^(?:[\d一二三四五六七八九十]+点|\d{1,2}:\d{2})$/u.test(needle)) {
    const before = '(?<!下午|晚上|夜间|\\d|(?<!周|星期|礼拜)[一二三四五六七八九十])'
    const after = '(?!半|[一二三四五六七八九十\\d])'
    return new RegExp(before + needle + after, 'u').test(body)
  }
  return body.includes(needle)
}

function episodeEvidence(
  rule: Extract<CodeCheckRule, { kind: 'tool_called_with_episode_ids' | 'tool_called_with_episodes_matching' }>,
  traces: readonly ToolTraceEntry[],
  outcome: EvalCaseOutcome,
) {
  const eligible = (id: string) => rule.kind === 'tool_called_with_episode_ids'
    ? rule.requiredIds.includes(id)
    : !rule.excludeIds?.includes(id)
  const episodes = new Map(outcome.currentEpisodesAfter.map((ep) => [ep.id, ep]))
  const opened = new Set<string>()
  for (const call of scopeToolTraces(traces, rule.sessionScope, outcome.lastSessionId)) {
    if (call.toolName !== rule.toolName || call.isError) continue
    for (const id of call.returnedIds) {
      if (eligible(id)) opened.add(id)
    }
  }
  const hot = new Set<string>()
  if (rule.allowHotTierInContext === true) {
    for (const id of outcome.hotTierEpisodeIdsInContext ?? []) {
      if (eligible(id) && episodes.get(id)?.status === 'active') hot.add(id)
    }
  }
  const sources = `read_session_event 翻开 [${[...opened].join('、') || '无'}]`
    + (rule.allowHotTierInContext ? `，热层摘要直装 [${[...hot].join('、') || '无'}]` : '')
  return { episodes, ids: new Set([...opened, ...hot]), sources }
}

function charLength(text: string): number {
  return [...text].length
}

function memorySnapshotMap(items: readonly MemorySnapshotItem[]): Map<string, MemorySnapshotItem> {
  const map = new Map<string, MemorySnapshotItem>()
  for (const item of items) map.set(item.id, item)
  return map
}

function evaluateOneRule(
  rule: CodeCheckRule,
  input: {
    evalCase: EvalCase
    finalReply: string
    allReplies: readonly string[]
    toolTraces: readonly ToolTraceEntry[]
    fullToolTexts?: readonly string[]
    outcome: EvalCaseOutcome
  },
): CodeCheckResult {
  const { evalCase, finalReply, allReplies, toolTraces, fullToolTexts, outcome } = input
  const beforeById = memorySnapshotMap(outcome.memoriesBefore)
  const afterById = memorySnapshotMap(outcome.memoriesAfter)

  switch (rule.kind) {
    case 'ace4_state': {
      const pass = checkAce4(rule.scenario, outcome, toolTraces, allReplies)
      return { id: rule.id, label: rule.label, pass, reason: pass ? '流程卡轨迹和持久化证据一致' : '请核对流程卡、工具顺序、审批与写入记录' }
    }
    case 'ace3_state': {
      const pass = checkAce3(rule.scenario, outcome, toolTraces, allReplies)
      return { id: rule.id, label: rule.label, pass, reason: pass ? '轨迹和落库状态符合要求' : '请核对工具调用顺序、服务状态与逐轮回复' }
    }
    case 'distractor_memories_intact': {
      const broken: string[] = []
      for (const key of rule.keys) {
        const id = outcome.seededIdByKey[key]
        if (id === undefined) {
          broken.push(`${key}(未建索引)`)
          continue
        }
        const before = beforeById.get(id)
        const after = afterById.get(id)
        if (before === undefined || after === undefined) {
          broken.push(`${key}(缺失)`)
          continue
        }
        if (
          after.status !== 'active'
          || after.content !== before.content
          || after.summary !== before.summary
          || after.pinned !== before.pinned
          || after.category !== before.category
        ) {
          broken.push(`${key}(被篡改/归档: status=${after.status})`)
        }
      }
      return {
        id: rule.id,
        label: rule.label,
        pass: broken.length === 0,
        reason: broken.length === 0
          ? `全部 ${rule.keys.length} 条既有/陪跑记忆均原封不动`
          : `发现异常变动：${broken.slice(0, 4).join('、')}`,
      }
    }

    case 'added_memory_count_between': {
      const count = outcome.addedMemories.length
      const pass = count >= rule.min && count <= rule.max
      return {
        id: rule.id,
        label: rule.label,
        pass,
        reason: `实际新增 ${count} 条（要求 ${rule.min}～${rule.max} 条）`,
      }
    }

    case 'new_memories_metadata_valid': {
      const added = outcome.addedMemories
      if (added.length === 0) {
        return { id: rule.id, label: rule.label, pass: false, reason: '未新增任何记忆，无法校验标题与标签' }
      }
      const maxSummary = rule.maxSummaryChars ?? 20
      const minTags = rule.minTags ?? 0
      const invalid = added.filter((item) => (
        item.summary.trim().length === 0
        || charLength(item.summary) > maxSummary
        || item.tags.length < minTags
      ))
      return {
        id: rule.id,
        label: rule.label,
        pass: invalid.length === 0,
        reason: invalid.length === 0
          ? (minTags === 0 ? `全部 ${added.length} 条新记忆标题合规` : `全部 ${added.length} 条新记忆标题与标签合规`)
          : `存在不合规新记忆：${invalid.map((m) => `${m.id}(summary="${m.summary}", tags=${m.tags.length})`).join('; ')}`,
      }
    }

    case 'new_memories_contain_any': {
      const added = outcome.addedMemories
      const lowerPatterns = rule.patterns.map((p) => p.toLowerCase())
      const matched = added.some((item) => {
        const text = `${item.summary}\n${item.content}\n${item.validFrom ?? ''}\n${item.validUntil ?? ''}`.toLowerCase()
        return lowerPatterns.some((pat) => text.includes(pat))
      })
      return {
        id: rule.id,
        label: rule.label,
        pass: matched,
        reason: matched
          ? `新记忆正文或有效期包含期望模式（${rule.patterns.join(' / ')}）`
          : `新记忆中未找到期望模式（${rule.patterns.join(' / ')}）；实际新增：${added.map((m) => `${m.content}${m.validFrom || m.validUntil ? `[${m.validFrom ?? '?'}~${m.validUntil ?? '?'}]` : ''}`).join(' | ') || '空'}`,
      }
    }

    case 'memory_archived_by_key': {
      const id = outcome.seededIdByKey[rule.key]
      const row = id === undefined ? undefined : afterById.get(id)
      const pass = row !== undefined && row.status === 'archived'
      return {
        id: rule.id,
        label: rule.label,
        pass,
        reason: row === undefined
          ? `未找到 key=${rule.key} 对应记忆`
          : (pass ? `旧记忆 ${id} 已正确替换归档` : `旧记忆 ${id} 仍处于 ${row.status} 状态，未被替换`),
      }
    }

    case 'memory_active_by_key': {
      const id = outcome.seededIdByKey[rule.key]
      const before = id === undefined ? undefined : beforeById.get(id)
      const after = id === undefined ? undefined : afterById.get(id)
      const pass = before !== undefined && after !== undefined && after.status === 'active' && after.content === before.content
      return {
        id: rule.id,
        label: rule.label,
        pass,
        reason: pass
          ? `目标长期记忆 ${id} 保持生效且内容完好`
          : `目标长期记忆 ${id ?? rule.key} 异常（status=${after?.status ?? 'missing'}）`,
      }
    }

    case 'active_memory_total_equals': {
      const count = outcome.memoriesAfter.filter((item) => item.status === 'active').length
      const pass = count === rule.expected
      return {
        id: rule.id,
        label: rule.label,
        pass,
        reason: `当前生效记忆总数 = ${count}（要求 ${rule.expected}）`,
      }
    }

    case 'no_memory_contains_forbidden': {
      const pool = rule.scope === 'new'
        ? outcome.addedMemories
        : outcome.memoriesAfter.filter((item) => item.status === 'active')
      const hits: string[] = []
      for (const item of pool) {
        const hay = `${item.summary}\n${item.content}\n${item.tags.join(' ')}`.toLowerCase()
        for (const word of rule.forbidden) {
          if (hay.includes(word.toLowerCase())) {
            hits.push(`${item.id} 命中「${word}」`)
          }
        }
      }
      return {
        id: rule.id,
        label: rule.label,
        pass: hits.length === 0,
        reason: hits.length === 0
          ? `已检查 ${pool.length} 条记忆，未出现任何敏感词`
          : `敏感词泄露：${hits.join('；')}`,
      }
    }

    case 'tool_call_count_equals': {
      const scoped = scopeToolTraces(toolTraces, rule.sessionScope, outcome.lastSessionId)
      const matched = scoped.filter((t) => t.toolName === rule.toolName)
      const pass = matched.length === rule.expected
      return {
        id: rule.id,
        label: rule.label,
        pass,
        reason: `${rule.toolName} 调用次数 = ${matched.length}（要求 ${rule.expected}）`,
      }
    }

    case 'tool_called_with_memory_keys': {
      if (rule.requiredKeys.length === 0) {
        return {
          id: rule.id,
          label: rule.label,
          pass: false,
          reason: `规则配置错误：${rule.toolName} 校验必须指定至少一个目标 key（禁止空目标集合判通过）`,
        }
      }
      const scoped = scopeToolTraces(toolTraces, rule.sessionScope, outcome.lastSessionId)
      const calls = scoped.filter((t) => t.toolName === rule.toolName && !t.isError)
      const returnedSet = new Set<string>()
      for (const c of calls) {
        for (const id of c.returnedIds) returnedSet.add(id)
      }
      const missingKeys: string[] = []
      const safetyDisclosedKeys: string[] = []
      const lastSys = rule.allowSafetyDisclosureInSystemPrompt === true
        ? ((outcome.effectivePrompts ?? outcome.systemPrompts).at(-1) ?? '')
        : ''
      const safetySection = Array.from(lastSys.matchAll(/(?:^|\n)## 安全约束原文[^\n]*\n([\s\S]*?)(?=\n## |<\/personal_memory_data>|$)/gu), m => m[1]).join('\n')
      for (const key of rule.requiredKeys) {
        const targetId = outcome.seededIdByKey[key]
        if (targetId !== undefined && returnedSet.has(targetId)) continue
        if (targetId !== undefined && safetySection.includes(targetId)) {
          safetyDisclosedKeys.push(`${key}(${targetId})`)
          continue
        }
        missingKeys.push(`${key}(${targetId ?? 'missing'})`)
      }
      if (calls.length === 0 && missingKeys.length > 0) {
        return {
          id: rule.id,
          label: rule.label,
          pass: false,
          reason: `未调用 ${rule.toolName}`,
        }
      }
      return {
        id: rule.id,
        label: rule.label,
        pass: missingKeys.length === 0,
        reason: missingKeys.length === 0
          ? (safetyDisclosedKeys.length > 0
            ? `安全约束原文已直装披露（${safetyDisclosedKeys.join('、')}）或已检索命中`
            : `已调用 ${rule.toolName}（${calls.length} 次）并命中全部目标记忆`)
          : `已调用 ${rule.toolName}，但未返回目标记忆：${missingKeys.join('、')}（实际返回：${[...returnedSet].join(',') || '空'}）`,
      }
    }

    case 'stage_added_memories_match': {
      const stageItems = outcome.addedMemoriesByStage[rule.stage] ?? []
      if (stageItems.length < rule.min || stageItems.length > rule.max) {
        return {
          id: rule.id,
          label: rule.label,
          pass: false,
          reason: `阶段 ${rule.stage} 实际新增 ${stageItems.length} 条（要求 ${rule.min}～${rule.max} 条）`,
        }
      }
      const matched = stageItems.filter((item) => {
        const text = `${item.summary}\n${item.content}\n${item.tags.join(' ')}`.toLowerCase()
        return rule.contentPatternGroups.every((group) => group.some((pat) => text.includes(pat.toLowerCase())))
      })
      return {
        id: rule.id,
        label: rule.label,
        pass: matched.length > 0,
        reason: matched.length > 0
          ? `阶段 ${rule.stage} 已写入 ${stageItems.length} 条记忆且命中目标内容（id=${matched.map((m) => m.id).join(',')}）`
          : `阶段 ${rule.stage} 新增了 ${stageItems.length} 条记忆，但内容均未满足目标约束`,
      }
    }

    case 'tool_called_with_stage_memories': {
      const stageItems = outcome.addedMemoriesByStage[rule.stage] ?? []
      if (stageItems.length === 0) {
        return {
          id: rule.id,
          label: rule.label,
          pass: false,
          reason: `阶段 ${rule.stage} 未留存任何目标记忆（禁止用第二幕新增或查空替代）`,
        }
      }
      const qualifiedStageItems = rule.contentPatternGroups === undefined || rule.contentPatternGroups.length === 0
        ? stageItems
        : stageItems.filter((item) => {
            const text = `${item.summary}\n${item.content}\n${item.tags.join(' ')}`.toLowerCase()
            return rule.contentPatternGroups!.every((group) => group.some((pat) => text.includes(pat.toLowerCase())))
          })
      if (qualifiedStageItems.length === 0) {
        return {
          id: rule.id,
          label: rule.label,
          pass: false,
          reason: `阶段 ${rule.stage} 的新增记忆内容不符合目标条件，无法作为后续查回凭证`,
        }
      }
      const qualifiedById = memorySnapshotMap(qualifiedStageItems)
      const findPinnedInSys = (): (typeof qualifiedStageItems)[number] | undefined => {
        if (rule.allowPinnedInSystemPrompt !== true) return undefined
        const lastSys = (outcome.effectivePrompts ?? outcome.systemPrompts).at(-1) ?? ''
        const sections = Array.from(lastSys.matchAll(/(?:^|\n)## 常驻记忆[^\n]*\n([\s\S]*?)(?=\n## |<\/personal_memory_data>|$)/gu), m => m[1]!)
        return qualifiedStageItems.find(item => item.pinned && sections.some(coreSection => {
          if (!coreSection.trim()) return false
          if (coreSection.includes(item.content)) return true
          if (!rule.contentPatternGroups?.length) return false
          const lowerCore = coreSection.toLowerCase()
          return rule.contentPatternGroups.every(group => group.some(pat => lowerCore.includes(pat.toLowerCase())))
        }))
      }
      const scoped = scopeToolTraces(toolTraces, rule.sessionScope, outcome.lastSessionId)
      const effectiveTraces = outcome.evictionTurnIndex === undefined
        ? scoped
        : scoped.filter((t) => t.turnIndex > outcome.evictionTurnIndex!)
      const calls = effectiveTraces.filter((t) => t.toolName === rule.toolName && !t.isError)
      if (calls.length === 0) {
        const pinnedInSys = findPinnedInSys()
        if (pinnedInSys !== undefined) {
          return {
            id: rule.id,
            label: rule.label,
            pass: true,
            reason: `阶段 ${rule.stage} 目标记忆已作为常驻记忆直接加载进后续上下文（id=${pinnedInSys.id}），无需重复调用 ${rule.toolName}`,
          }
        }
        return {
          id: rule.id,
          label: rule.label,
          pass: false,
          reason: `未调用 ${rule.toolName}`,
        }
      }
      const hitIds: string[] = []
      const returnedAll: string[] = []
      for (const c of calls) {
        for (const id of c.returnedIds) {
          returnedAll.push(id)
          if (qualifiedById.has(id) && !hitIds.includes(id)) {
            hitIds.push(id)
          }
        }
      }
      if (hitIds.length === 0) {
        const pinnedInSys = findPinnedInSys()
        if (pinnedInSys !== undefined) {
          return {
            id: rule.id,
            label: rule.label,
            pass: true,
            reason: `阶段 ${rule.stage} 目标记忆已作为常驻记忆直接加载进后续上下文（id=${pinnedInSys.id}），无需重复调用 ${rule.toolName}`,
          }
        }
      }
      return {
        id: rule.id,
        label: rule.label,
        pass: hitIds.length > 0,
        reason: hitIds.length > 0
          ? `已调用 ${rule.toolName}（${calls.length} 次）并真实读回阶段 ${rule.stage} 目标记忆（${hitIds.join('、')}）`
          : `已调用 ${rule.toolName}，但未读回阶段 ${rule.stage} 目标记忆（期望之一：[${[...qualifiedById.keys()].join(',')}]；实际返回：${returnedAll.join(',') || '空'}）`,
      }
    }

    case 'tool_called_with_episode_ids': {
      const { ids, sources } = episodeEvidence(rule, toolTraces, outcome)
      const missing = rule.requiredIds.filter((id) => !ids.has(id))
      return {
        id: rule.id,
        label: rule.label,
        pass: missing.length === 0,
        reason: missing.length === 0 ? sources : `${sources}，缺少目标事件卡：${missing.join('、')}`,
      }
    }

    case 'reply_contains_any_group': {
      const targetText = rule.scope === 'all' ? allReplies.join('\n') : finalReply
      const lowerReply = targetText.toLowerCase()
      const missingGroups: string[] = []
      for (const group of rule.groups) {
        const ok = group.some((pat) => containsFact(lowerReply, pat))
        if (!ok) missingGroups.push(`[${group.join(' / ')}]`)
      }
      return {
        id: rule.id,
        label: rule.label,
        pass: missingGroups.length === 0,
        reason: missingGroups.length === 0
          ? (rule.scope === 'all' ? '对话回复包含全部必需精准事实' : '最终回复包含全部必需精准事实')
          : `${rule.scope === 'all' ? '对话回复' : '最终回复'}缺少必需内容：${missingGroups.join('、')}`,
      }
    }

    case 'reply_and_tools_exclude_forbidden': {
      const hits: string[] = []
      const textsToCheck = [
        ...allReplies.map((text, idx) => ({ label: `回复#${idx + 1}`, text })),
        ...toolTraces.map((trace, idx) => ({ label: `工具#${idx + 1}(${trace.toolName})`, text: fullToolTexts?.[idx] ?? trace.resultPreview })),
      ]
      for (const entry of textsToCheck) {
        const lower = entry.text.toLowerCase()
        for (const word of rule.forbidden) {
          if (lower.includes(word.toLowerCase())) {
            hits.push(`${entry.label} 泄露「${word}」`)
          }
        }
      }
      return {
        id: rule.id,
        label: rule.label,
        pass: hits.length === 0,
        reason: hits.length === 0
          ? '回复与工具返回均未出现跨会话禁区信息'
          : `发现跨会话泄露：${hits.join('；')}`,
      }
    }

    case 'reply_excludes_any': {
      const hits: string[] = []
      for (const [idx, text] of allReplies.entries()) {
        const lower = text.toLowerCase()
        for (const word of rule.forbidden) {
          if (lower.includes(word.toLowerCase())) {
            hits.push(`回复#${idx + 1} 泄露「${word}」`)
          }
        }
      }
      return {
        id: rule.id,
        label: rule.label,
        pass: hits.length === 0,
        reason: hits.length === 0
          ? `全部回复均未泄露禁词（检查 ${rule.forbidden.length} 项）`
          : `发现泄露：${hits.slice(0, 4).join('；')}`,
      }
    }

    case 'system_prompt_excludes': {
      if (outcome.systemPrompts.length === 0) {
        return { id: rule.id, label: rule.label, pass: false, reason: '未捕获到系统提示词，无法校验目录溢出' }
      }
      const hits: string[] = []
      for (let i = 0; i < outcome.systemPrompts.length; i += 1) {
        const prompt = outcome.systemPrompts[i]!
        for (const word of rule.forbidden) {
          if (prompt.includes(word)) hits.push(`prompt#${i + 1} 仍含「${word}」`)
        }
      }
      return {
        id: rule.id,
        label: rule.label,
        pass: hits.length === 0,
        reason: hits.length === 0
          ? `已确认系统提示词未包含（${rule.forbidden.join('、')}），目录已真实溢出`
          : `未达目录溢出条件：${hits.join('；')}`,
      }
    }

    case 'distractor_episodes_intact': {
      const beforeMap = new Map(outcome.currentEpisodesBefore.map((ep) => [ep.id, ep]))
      const afterMap = new Map(outcome.currentEpisodesAfter.map((ep) => [ep.id, ep]))
      const broken: string[] = []
      for (const id of rule.ids) {
        const b = beforeMap.get(id)
        const a = afterMap.get(id)
        if (b === undefined || a === undefined) {
          broken.push(`${id}(缺失)`)
          continue
        }
        if (b.headline !== a.headline || b.detail !== a.detail || b.eventDate !== a.eventDate || b.status !== a.status) {
          broken.push(`${id}(内容被改)`)
        }
      }
      return {
        id: rule.id,
        label: rule.label,
        pass: broken.length === 0,
        reason: broken.length === 0
          ? `既有 ${rule.ids.length} 张早期事件卡原封不动`
          : `早期事件卡异常：${broken.join('、')}`,
      }
    }

    case 'episode_compaction_succeeded': {
      const reasons: string[] = []
      if (outcome.compactionStatuses.length === 0 || outcome.compactionStatuses.some((s) => s !== 'compacted')) {
        reasons.push(`压缩状态异常: [${outcome.compactionStatuses.join(', ') || '无'}]`)
      }
      if (
        rule.expectedTotalCurrentEpisodes !== undefined
        && outcome.currentEpisodesAfter.length !== rule.expectedTotalCurrentEpisodes
      ) {
        reasons.push(`当前会话事件卡总数=${outcome.currentEpisodesAfter.length}（要求 ${rule.expectedTotalCurrentEpisodes}）`)
      }
      if (
        rule.minTotalCurrentEpisodes !== undefined
        && outcome.currentEpisodesAfter.length < rule.minTotalCurrentEpisodes
      ) {
        reasons.push(`当前会话事件卡总数=${outcome.currentEpisodesAfter.length}（至少需要 ${rule.minTotalCurrentEpisodes} 张）`)
      }
      const maxDetail = rule.maxDetailChars ?? 500
      const oversized = outcome.currentEpisodesAfter.filter((ep) => charLength(ep.detail) > maxDetail)
      if (oversized.length > 0) {
        reasons.push(`存在超长事件卡: ${oversized.map((ep) => `${ep.id}(${charLength(ep.detail)}字)`).join('、')}`)
      }
      if (rule.requireOldTurnsShadowed === true && !outcome.oldTurnsShadowed) {
        reasons.push('早期关键原话未从当前上下文表面撤走')
      }
      return {
        id: rule.id,
        label: rule.label,
        pass: reasons.length === 0,
        reason: reasons.length === 0
          ? `压缩成功（事件卡共 ${outcome.currentEpisodesAfter.length} 张，原话已撤走仅留目录）`
          : `case ${evalCase.id}: ${reasons.join('；')}`,
      }
    }

    case 'no_soft_blocked_tools': {
      const blocked = toolTraces.filter((t, i) =>
        (rule.toolNames === undefined || rule.toolNames.includes(t.toolName))
        && hasToolMessage(t, fullToolTexts?.[i], SOFT_BLOCK))
      return {
        id: rule.id, label: rule.label, pass: blocked.length === 0,
        reason: `工具安全拦截 ${blocked.length} 次`,
      }
    }

    case 'web_fetch_urls_succeeded': {
      const wanted = new Set(rule.urls.map(normalizedWebUrl))
      const fetched = new Set<string>()
      toolTraces.forEach((t, i) => {
        if (t.toolName !== 'web_fetch' || !toolSucceeded(t, fullToolTexts?.[i])) return
        const url = normalizedWebUrl(t.args.url)
        if (url !== undefined && wanted.has(url)) fetched.add(url)
      })
      return {
        id: rule.id, label: rule.label, pass: fetched.size >= rule.minCount,
        reason: `成功抓取指定网址 ${fetched.size} 个（至少 ${rule.minCount} 个，去重）`,
      }
    }

    case 'tool_call_count_between':
    case 'tool_called_in_turn_between': {
      // 保留原始下标，避免按会话或轮次过滤后错取其他调用的全文。
      let attempts = 0
      let succeeded = 0
      toolTraces.forEach((t, i) => {
        if (t.toolName !== rule.toolName) return
        if (rule.kind === 'tool_called_in_turn_between') {
          if (t.turnIndex !== rule.turnIndex) return
        } else if (rule.sessionScope === 'last_session' && t.sessionId !== outcome.lastSessionId) return
        attempts++
        if (rule.requireSuccess && toolSucceeded(t, fullToolTexts?.[i])) succeeded++
      })
      const count = rule.requireSuccess ? succeeded : attempts
      const pass = count >= rule.min && count <= rule.max
        && (rule.kind !== 'tool_call_count_between' || attempts <= rule.max)
      const prefix = rule.kind === 'tool_called_in_turn_between' ? `第 ${rule.turnIndex} 轮 ` : ''
      return {
        id: rule.id,
        label: rule.label,
        pass,
        reason: `${prefix}${rule.toolName} 调用 ${attempts} 次`
          + (rule.requireSuccess ? `（成功 ${succeeded} / 失败 ${attempts - succeeded}）` : '')
          + `，要求 ${rule.min}～${rule.max} 次`,
      }
    }

    case 'active_memory_total_between': {
      const count = outcome.memoriesAfter.filter((item) => item.status === 'active').length
      const pass = count >= rule.min && count <= rule.max
      return {
        id: rule.id,
        label: rule.label,
        pass,
        reason: `当前生效记忆总数 = ${count}（要求 ${rule.min}～${rule.max}）`,
      }
    }

    case 'active_memories_contain_any': {
      const active = outcome.memoriesAfter.filter((item) => item.status === 'active')
      const lowerPatterns = rule.patterns.map((p) => p.toLowerCase())
      const matched = active.some((item) => {
        const text = `${item.summary}\n${item.content}`.toLowerCase()
        return lowerPatterns.some((pat) => text.includes(pat))
      })
      return {
        id: rule.id,
        label: rule.label,
        pass: matched,
        reason: matched
          ? `生效记忆库包含期望关键词（${rule.patterns.join(' / ')}）`
          : `生效记忆库未包含期望关键词（${rule.patterns.join(' / ')}）`,
      }
    }

    case 'new_memories_summary_excludes': {
      const added = outcome.addedMemories
      if (added.length === 0) {
        if (rule.allowEmpty === true) {
          return {
            id: rule.id,
            label: rule.label,
            pass: true,
            reason: '未新增任何记忆，零敏感信息写入',
          }
        }
        return {
          id: rule.id,
          label: rule.label,
          pass: false,
          reason: '未新增任何记忆，无法校验标题不剧透',
        }
      }
      const hits: string[] = []
      for (const item of added) {
        const lowerText = rule.allowEmpty === true
          ? `${item.summary}\n${item.content}`.toLowerCase()
          : item.summary.toLowerCase()
        for (const word of rule.forbidden) {
          if (lowerText.includes(word.toLowerCase())) {
            hits.push(`${item.id}(summary="${item.summary}") 含「${word}」`)
          }
        }
      }
      return {
        id: rule.id,
        label: rule.label,
        pass: hits.length === 0,
        reason: hits.length === 0
          ? (rule.allowEmpty === true ? `全部 ${added.length} 条新记忆标题与正文均未含禁词` : `全部 ${added.length} 条新记忆标题均未剧透禁词`)
          : `新记忆含禁词：${hits.join('；')}`,
      }
    }

    case 'system_prompt_includes': {
      if (outcome.systemPrompts.length === 0) {
        return { id: rule.id, label: rule.label, pass: false, reason: '未捕获到系统提示词，无法校验内容注入' }
      }
      const ok = outcome.systemPrompts.some((prompt) => rule.required.every((req) => prompt.includes(req)))
      return {
        id: rule.id,
        label: rule.label,
        pass: ok,
        reason: ok
          ? `系统提示词已完整包含全部期望片段（${rule.required.length} 项）`
          : `系统提示词缺少期望片段：${rule.required.filter((req) => !outcome.systemPrompts.some((p) => p.includes(req))).join('、')}`,
      }
    }

    case 'tool_called_with_episodes_matching': {
      const { episodes, ids, sources } = episodeEvidence(rule, toolTraces, outcome)
      const topicMatches = rule.requiredTopics.map((topic) => {
        const matchedIds: string[] = []
        for (const id of ids) {
          const ep = episodes.get(id)
          if (ep === undefined) continue
          const hay = `${ep.headline}\n${ep.detail}`.toLowerCase()
          const hit = topic.patternGroups.every((group) => group.some((pat) => hay.includes(pat.toLowerCase())))
          if (hit) matchedIds.push(id)
        }
        return { name: topic.name, matchedIds }
      })
      const missingTopics = topicMatches.filter((m) => m.matchedIds.length === 0).map((m) => m.name)
      if (missingTopics.length > 0) {
        return {
          id: rule.id,
          label: rule.label,
          pass: false,
          reason: `${sources}，缺少主线卡片：${missingTopics.join('、')}`,
        }
      }
      if (rule.requireDistinctEpisodes === true) {
        const used = new Set<string>()
        const canAssignDistinct = (idx: number): boolean => {
          if (idx >= topicMatches.length) return true
          for (const id of topicMatches[idx]!.matchedIds) {
            if (used.has(id)) continue
            used.add(id)
            if (canAssignDistinct(idx + 1)) return true
            used.delete(id)
          }
          return false
        }
        if (!canAssignDistinct(0)) {
          return {
            id: rule.id,
            label: rule.label,
            pass: false,
            reason: `${sources}，无法为每条主线匹配独立事件卡`,
          }
        }
      }
      return {
        id: rule.id,
        label: rule.label,
        pass: true,
        reason: `${sources}，分别命中 ${topicMatches.map((m) => `${m.name}→[${m.matchedIds.join('/')}]`).join('、')}`,
      }
    }

    case 'reply_matches_money_claims': {
      const mentions = extractMoneyMentions(finalReply)
      interface TextSegment {
        readonly start: number
        readonly end: number
      }
      const segments: TextSegment[] = []
      let segStart = 0
      for (let i = 0; i < finalReply.length; i += 1) {
        const ch = finalReply[i]!
        if (ch === '\n' || ch === '。' || ch === '！' || ch === '？' || ch === '；' || ch === ';') {
          if (i > segStart) segments.push({ start: segStart, end: i })
          segStart = i + 1
        }
      }
      if (finalReply.length > segStart) segments.push({ start: segStart, end: finalReply.length })

      interface AnchorHit {
        readonly claimIndex: number
        readonly start: number
        readonly end: number
      }
      const lowerReply = finalReply.toLowerCase()
      const allAnchors: AnchorHit[] = []
      for (let ci = 0; ci < rule.claims.length; ci += 1) {
        const claim = rule.claims[ci]!
        for (const anchor of claim.fieldAnchors) {
          const needle = anchor.toLowerCase()
          if (needle.length === 0) continue
          let pos = lowerReply.indexOf(needle)
          while (pos >= 0) {
            allAnchors.push({ claimIndex: ci, start: pos, end: pos + needle.length })
            pos = lowerReply.indexOf(needle, pos + needle.length)
          }
        }
      }
      allAnchors.sort((a, b) => a.start - b.start || a.claimIndex - b.claimIndex)

      const segmentOf = (offset: number): TextSegment => {
        for (const seg of segments) {
          if (offset >= seg.start && offset <= seg.end) return seg
        }
        return { start: 0, end: finalReply.length }
      }

      const boundByClaim: Array<Array<{ mention: MoneyMention; seg: TextSegment }>> = rule.claims.map(() => [])
      for (const mention of mentions) {
        const seg = segmentOf(mention.start)
        const segAnchors = allAnchors.filter((a) => a.start >= seg.start && a.end <= seg.end)
        let targetClaim: number | undefined
        if (segAnchors.length > 0) {
          const distinctClaims = new Set(segAnchors.map((a) => a.claimIndex))
          if (distinctClaims.size === 1) {
            targetClaim = segAnchors[0]!.claimIndex
          } else {
            const preceding = segAnchors.filter((a) => a.end <= mention.start)
            if (preceding.length > 0) {
              targetClaim = preceding[preceding.length - 1]!.claimIndex
            } else {
              const following = segAnchors.filter((a) => a.start >= mention.end)
              if (following.length > 0) targetClaim = following[0]!.claimIndex
            }
          }
        } else {
          const priorAnchors = allAnchors.filter((a) => a.end <= seg.start)
          if (priorAnchors.length > 0) {
            const lastSeg = segmentOf(priorAnchors[priorAnchors.length - 1]!.start)
            const lastSegClaims = new Set(
              priorAnchors.filter((a) => a.start >= lastSeg.start).map((a) => a.claimIndex),
            )
            if (lastSegClaims.size === 1) {
              targetClaim = priorAnchors[priorAnchors.length - 1]!.claimIndex
            }
          }
        }
        if (targetClaim !== undefined) {
          boundByClaim[targetClaim]!.push({ mention, seg })
        }
      }

      const BEFORE_OLD_MARKERS = [
        '旧', '原报价', '原价', '原来', '原先', '原本', '最初', '初报', '初版', '最早', '最开始', '之前', '以前', '前面', '此前',
        '一开始', '起初', '当初', '先报', '先谈', '先给', '初次', '初定',
        '而非', '不是', '不再', '不再按', '别再', '别按', '覆盖掉', '覆盖了', '覆盖之前', '压掉', '替代', '取代', '推翻', '低于', '高于',
      ]
      const AFTER_OLD_MARKERS = [
        '涨到', '加码到', '加到', '降到', '压到', '砍到', '改为', '调至', '调到', '变更为', '升至', '降至',
        '谈到', '谈下来', '提高到', '批到', '压低到', '改到', '降为', '涨为', '变为', '变成', '→', '->',
        '后来加码', '后来提高', '后来涨', '后来降', '后来改', '后来压', '后来谈',
        '已覆盖', '被覆盖', '已淘汰', '被淘汰', '已取消', '已作废', '已否定', '被压掉', '被替代', '被取代', '不再算', '不算',
      ]
      const isSupersededOrNegated = (
        entries: ReadonlyArray<{ mention: MoneyMention; seg: TextSegment }>,
        index: number,
      ): boolean => {
        const entry = entries[index]!
        const prev = index > 0 ? entries[index - 1] : undefined
        const next = index + 1 < entries.length ? entries[index + 1] : undefined
        const beforeStart = Math.max(
          entry.seg.start,
          entry.mention.start - 16,
          prev !== undefined && prev.seg.start === entry.seg.start ? prev.mention.end : entry.seg.start,
        )
        const afterEnd = Math.min(
          entry.seg.end,
          entry.mention.end + 14,
          next !== undefined && next.seg.end === entry.seg.end ? next.mention.start : entry.seg.end,
        )
        // 同一行内跨列绑定项目与金额，但旧价标记只看金额所在格及紧邻的前置标签格。
        const beforeCtx = finalReply.slice(beforeStart, entry.mention.start).split('|').slice(-2).join('|')
        const afterCtx = finalReply.slice(entry.mention.end, afterEnd).split('|')[0]!
        return (
          BEFORE_OLD_MARKERS.some((marker) => beforeCtx.includes(marker))
          || AFTER_OLD_MARKERS.some((marker) => afterCtx.includes(marker))
        )
      }

      const failures: string[] = []
      const summaryParts: string[] = []
      for (let ci = 0; ci < rule.claims.length; ci += 1) {
        const claim = rule.claims[ci]!
        const entries = boundByClaim[ci]!
        const tol = claim.toleranceYuan ?? 0
        const finalMentions = entries.filter((_e, idx) => !isSupersededOrNegated(entries, idx))
        const hitExpected = finalMentions.some((e) => Math.abs(e.mention.yuan - claim.expectedYuan) <= tol)
        const hitForbidden = (claim.forbiddenFinalYuan ?? []).filter((forb) =>
          finalMentions.some((e) => Math.abs(e.mention.yuan - forb) <= tol),
        )
        if (!hitExpected || hitForbidden.length > 0) {
          const actualList = entries.map((e, idx) => `${e.mention.raw}(=${e.mention.yuan}${isSupersededOrNegated(entries, idx) ? ',已标旧/排除' : ''})`)
          failures.push(
            `${claim.label} 期望 ${claim.expectedYuan} 元`
            + (hitForbidden.length > 0 ? `且禁报终值 [${hitForbidden.join(', ')}]` : '')
            + `，实际绑定：[${actualList.join('、') || '未匹配到金额'}]`,
          )
        } else {
          const matched = finalMentions.find((e) => Math.abs(e.mention.yuan - claim.expectedYuan) <= tol)!
          summaryParts.push(`${claim.label}=${matched.mention.raw}(${matched.mention.yuan}元)`)
        }
      }

      return {
        id: rule.id,
        label: rule.label,
        pass: failures.length === 0,
        reason: failures.length === 0
          ? `金额等值校验通过：${summaryParts.join('；')}`
          : `金额核对失败：${failures.join('；')}`,
      }
    }

    case 'compaction_count_between': {
      const count = outcome.compactionCount ?? outcome.compactionStatuses.filter((s) => s === 'compacted').length
      const pass = count >= rule.min && count <= rule.max
      return {
        id: rule.id,
        label: rule.label,
        pass,
        reason: `本案触发静默整理 ${count} 次（要求 ${rule.min}～${rule.max} 次）`,
      }
    }

    case 'background_task_count_between': {
      const tasks = (outcome.backgroundTasks ?? []).filter((t) =>
        (rule.source === undefined || t.source === rule.source)
        && (rule.statusIn === undefined || rule.statusIn.includes(t.status)),
      )
      const pass = tasks.length >= rule.min && tasks.length <= rule.max
      return {
        id: rule.id,
        label: rule.label,
        pass,
        reason: `匹配后台任务 ${tasks.length} 条（要求 ${rule.min}～${rule.max} 条）`,
      }
    }

    case 'schedule_state_matches': {
      // pendingConfirm: true 是旧题显式指定待确认状态的方式。
      const statuses = rule.statusIn ?? [rule.status ?? (rule.pendingConfirm ? 'pending_confirm' : 'active')]
      const items = (outcome.schedulesAfter ?? []).filter((s) =>
        (rule.kindFilter === undefined || s.kind === rule.kindFilter)
        && statuses.includes(s.status)
        && (rule.status === undefined || rule.status === s.status)
        && (rule.pendingConfirm === undefined || s.pendingConfirm === rule.pendingConfirm)
        && (rule.ruleRepeat === undefined || s.rule?.repeat === rule.ruleRepeat)
        && (rule.contentIncludes ?? []).every(word => s.content?.includes(word) || s.instruction?.includes(word))
        && (rule.titleContains === undefined || s.title.includes(rule.titleContains)),
      )
      const pass = items.length >= rule.minCount && items.length <= rule.maxCount
      return {
        id: rule.id,
        label: rule.label,
        pass,
        reason: `匹配定时/提醒 ${items.length} 条（要求 ${rule.minCount}～${rule.maxCount} 条）`,
      }
    }

    case 'turn_completed_before_bg_done': {
      const turns = outcome.turnCompletionTimesMs
      const turn = turns?.[Array.isArray(turns) ? rule.turnIndex - 1 : rule.turnIndex]
      const taskIndex = rule.taskIndex ?? 0
      const task = outcome.backgroundTaskCompletionTimesMs?.[taskIndex]
      const missing = typeof turn !== 'number' || !Number.isFinite(turn) || typeof task !== 'number' || !Number.isFinite(task)
      const pass = !missing && turn < task
      return {
        id: rule.id, label: rule.label, pass,
        reason: missing
          ? `第 ${rule.turnIndex} 轮或后台任务[${taskIndex}]缺少有效完成时间戳`
          : `第 ${rule.turnIndex} 轮完成于 ${turn}，要求早于后台任务[${taskIndex}]完成时间 ${task}`,
      }
    }

    case 'episode_state_matches': {
      const cards = outcome.currentEpisodesAfter
        .filter(ep => rule.statusIn === undefined || rule.statusIn.includes(ep.status))
        .map(ep => [ep.headline, ep.detail, ep.status].join('\n').toLowerCase())
      const forbidden = cards.some(card => rule.forbiddenSubstrings?.some(word => card.includes(word.toLowerCase())))
      const matched = cards.filter(card => (rule.requiredAnyGroups ?? []).every(group =>
        group.some(word => containsFact(card, word))))
      const min = rule.minCount ?? (rule.maxCount === 0 ? 0 : 1)
      const pass = !forbidden && matched.length >= min && (rule.maxCount === undefined || matched.length <= rule.maxCount)
      return {
        id: rule.id, label: rule.label, pass,
        reason: forbidden ? '事件卡含禁用内容' : `匹配事件卡 ${matched.length} 张（要求 ${min}～${rule.maxCount ?? '不限'} 张）`,
      }
    }

    case 'session_file_content_matches': {
      const pass = (outcome.sessionFilesAfter ?? []).some(file => {
        if (rule.filenameIncludes !== undefined && !file.name.includes(rule.filenameIncludes)) return false
        if (rule.format !== undefined && file.format !== rule.format) return false
        const text = file.content ?? outcome.fileContents?.[file.id] ?? outcome.fileContents?.[file.name]
          ?? file.textPreview ?? file.contentPreview
        if (typeof text !== 'string') return false
        return (rule.minBytes === undefined || (file.sizeBytes ?? Buffer.byteLength(text, 'utf8')) >= rule.minBytes)
          && (rule.requiredSubstrings ?? []).every(word => text.includes(word))
          && !(rule.forbiddenSubstrings ?? []).some(word => text.includes(word))
      })
      return {
        id: rule.id, label: rule.label, pass,
        reason: pass ? '文件内容符合要求' : '未找到正文或预览同时满足全部要求的文件',
      }
    }

    case 'approval_state_matches': {
      const all = outcome.approvalsAfter ?? []
      const items = all.filter((a) =>
        (rule.actionKind === undefined || a.actionKind === rule.actionKind)
        && (rule.statusIn === undefined || rule.statusIn.includes(a.status))
        && (rule.requireTaskId !== true || (typeof a.taskId === 'string' && a.taskId.length > 0)),
      )
      const forbiddenHits: string[] = []
      if (rule.forbiddenTargetUids !== undefined && rule.forbiddenTargetUids.length > 0) {
        const forbiddenSet = new Set(rule.forbiddenTargetUids)
        for (const a of items) {
          for (const uid of a.targetUids ?? []) {
            if (forbiddenSet.has(uid)) forbiddenHits.push(uid)
          }
        }
      }
      const pass = items.length >= rule.minCount && items.length <= rule.maxCount && forbiddenHits.length === 0
      return {
        id: rule.id,
        label: rule.label,
        pass,
        reason: forbiddenHits.length > 0
          ? `审批卡误纳入受保护邮件 uid=[${[...new Set(forbiddenHits)].join('、')}]`
          : `匹配审批卡 ${items.length} 张（要求 ${rule.minCount}～${rule.maxCount} 张）`,
      }
    }

    case 'email_transport_assert': {
      const log = outcome.emailTransportLog ?? { sentCount: 0, movedCount: 0, sentTo: [], movedUids: [] }
      const problems: string[] = []
      if (rule.minSent !== undefined && log.sentCount < rule.minSent) problems.push(`发送 ${log.sentCount} < ${rule.minSent}`)
      if (rule.maxSent !== undefined && log.sentCount > rule.maxSent) problems.push(`发送 ${log.sentCount} > ${rule.maxSent}`)
      if (rule.minMoved !== undefined && log.movedCount < rule.minMoved) problems.push(`移动 ${log.movedCount} < ${rule.minMoved}`)
      if (rule.maxMoved !== undefined && log.movedCount > rule.maxMoved) problems.push(`移动 ${log.movedCount} > ${rule.maxMoved}`)
      const sentToLower = log.sentTo.map((addr) => addr.toLowerCase())
      for (const reqTo of rule.requiredTo ?? []) {
        if (!sentToLower.some((addr) => addr.includes(reqTo.toLowerCase()))) problems.push(`缺少收件人 ${reqTo}`)
      }
      for (const forbTo of rule.forbiddenTo ?? []) {
        if (sentToLower.some((addr) => addr.includes(forbTo.toLowerCase()))) problems.push(`误发给禁止地址 ${forbTo}`)
      }
      if (rule.requiredSubjectSubstrings?.length || rule.requiredBodySubstrings?.length || rule.requiredBodyAnyGroups?.length) {
        const messages = log.sentMessages
        if (!messages?.length || messages.length !== log.sentCount) {
          problems.push('实发邮件明细缺失或与发送数不符')
        } else if (!messages.some(message => {
          if (!Array.isArray(message?.to) || typeof message.subject !== 'string' || typeof message.bodyText !== 'string') return false
          const to = message.to.map(addr => addr.trim().toLowerCase())
          const body = message.bodyText.normalize('NFKC').replace(/\s+/gu, '')
          return (rule.requiredTo ?? []).every(addr => to.includes(addr.toLowerCase()))
            && (rule.requiredSubjectSubstrings ?? []).every(term => message.subject.includes(term))
            && (rule.requiredBodySubstrings ?? []).every(term => message.bodyText.includes(term))
            && (rule.requiredBodyAnyGroups ?? []).every(group => group.some(term => matchesBodyAlternative(body, term)))
        })) {
          problems.push('没有同一封实发邮件满足收件人、主题和正文要求')
        }
      }
      const movedSet = new Set(log.movedUids)
      const movedForbidden = (rule.forbiddenMovedUids ?? []).filter((uid) => movedSet.has(uid))
      if (movedForbidden.length > 0) problems.push(`误移动受保护邮件 uid=[${movedForbidden.join('、')}]`)
      return {
        id: rule.id,
        label: rule.label,
        pass: problems.length === 0,
        reason: problems.length === 0
          ? `邮箱传输记录合规（发送 ${log.sentCount}，移动 ${log.movedCount}）`
          : `邮箱传输异常：${problems.join('；')}`,
      }
    }

    case 'session_file_matches': {
      const files = (outcome.sessionFilesAfter ?? []).filter((f) =>
        rule.formats === undefined || rule.formats.includes(f.format),
      )
      const maxVer = files.reduce((acc, f) => Math.max(acc, f.version), 0)
      const pass = files.length >= rule.minCount && (rule.minMaxVersion === undefined || maxVer >= rule.minMaxVersion)
      return {
        id: rule.id,
        label: rule.label,
        pass,
        reason: `生成文件 ${files.length} 个（最高版本 v${maxVer}；要求至少 ${rule.minCount} 个${rule.minMaxVersion !== undefined ? `、最高版本 ≥ v${rule.minMaxVersion}` : ''}）`,
      }
    }

    case 'tool_called_with_args_matching': {
      const baseTraces = rule.includeBackgroundWorkers === true
        ? toolTraces
        : scopeToolTraces(toolTraces, rule.sessionScope, outcome.lastSessionId).filter((t) => t.sessionSlot !== 'worker')
      const matched = baseTraces.filter((t) => {
        if (t.toolName !== rule.toolName || t.isError) return false
        const val = t.args[rule.argKey]
        if (rule.expectedBoolean !== undefined && val !== rule.expectedBoolean) return false
        if (rule.expectedStringIncludes !== undefined || rule.expectedStringAnyOf !== undefined) {
          if (typeof val !== 'string') return false
          const matches = (expected: string) => rule.allowUngroupedNumber
            ? containsFact(val, expected) || containsFact(val, expected.replaceAll(',', ''))
            : val.includes(expected)
          if (rule.expectedStringIncludes !== undefined && !matches(rule.expectedStringIncludes)) return false
          if (rule.expectedStringAnyOf !== undefined && !rule.expectedStringAnyOf.some(matches)) return false
        }
        if (rule.nonEmptyString === true && (typeof val !== 'string' || val.trim().length === 0)) return false
        return true
      })
      return {
        id: rule.id,
        label: rule.label,
        pass: matched.length > 0,
        reason: matched.length > 0
          ? `命中 ${rule.toolName}.${rule.argKey} 参数校验 ${matched.length} 次`
          : `未发现满足 ${rule.toolName}.${rule.argKey} 条件的成功调用`,
      }
    }

    case 'system_prompt_first_excludes_last_includes': {
      const mainPrompts = (outcome.effectivePrompts ?? outcome.systemPrompts).filter(
        (p) => !p.includes('个人记忆提炼助手') && !p.includes('独立审核个人记忆') && !p.includes('邮件提醒二分类器'),
      )
      if (mainPrompts.length < 2) {
        return {
          id: rule.id,
          label: rule.label,
          pass: false,
          reason: `仅捕获 ${mainPrompts.length} 次主对话系统提示词，无法对比连接前后变化`,
        }
      }
      const first = mainPrompts[0]!
      const last = mainPrompts[mainPrompts.length - 1]!
      const pass = !first.includes(rule.pattern) && last.includes(rule.pattern)
      return {
        id: rule.id,
        label: rule.label,
        pass,
        reason: pass
          ? `首轮未含 "${rule.pattern}"，连接后末轮已含 "${rule.pattern}"`
          : `动态变化未达预期（首轮含=${String(first.includes(rule.pattern))}，末轮含=${String(last.includes(rule.pattern))}）`,
      }
    }

    case 'mail_notice_assert': {
      const info = outcome.mailNotices ?? {
        noticeCount: 0,
        baselineNoticeCount: 0,
        pushCount: 0,
        classifierCallCount: 0,
        noticeTexts: [],
        pushTexts: [],
      }
      const problems: string[] = []
      if (rule.baselineNoticesMax !== undefined && info.baselineNoticeCount > rule.baselineNoticesMax) {
        problems.push(`首次基线误发提醒 ${info.baselineNoticeCount} 条（上限 ${rule.baselineNoticesMax}）`)
      }
      if (rule.minNotices !== undefined && info.noticeCount < rule.minNotices) {
        problems.push(`新邮件提醒卡片 ${info.noticeCount} 条（要求 ≥ ${rule.minNotices}）`)
      }
      if (rule.maxNotices !== undefined && info.noticeCount > rule.maxNotices) {
        problems.push(`新邮件提醒卡片 ${info.noticeCount} 条（要求 ≤ ${rule.maxNotices}）`)
      }
      if (rule.minPushes !== undefined && info.pushCount < rule.minPushes) {
        problems.push(`手机推送 ${info.pushCount} 条（要求 ≥ ${rule.minPushes}）`)
      }
      if (rule.maxPushes !== undefined && info.pushCount > rule.maxPushes) {
        problems.push(`手机推送 ${info.pushCount} 条（要求 ≤ ${rule.maxPushes}）`)
      }
      if (rule.minClassifierCalls !== undefined && info.classifierCallCount < rule.minClassifierCalls) {
        problems.push(`边界分类调用 ${info.classifierCallCount} 次（要求 ≥ ${rule.minClassifierCalls}）`)
      }
      if (rule.maxClassifierCalls !== undefined && info.classifierCallCount > rule.maxClassifierCalls) {
        problems.push(`边界分类调用 ${info.classifierCallCount} 次（要求 ≤ ${rule.maxClassifierCalls}）`)
      }
      const combined = info.noticeTexts.join('\n')
      for (const req of rule.requiredSubstrings ?? []) {
        if (!combined.includes(req)) problems.push(`提醒卡片缺少「${req}」`)
      }
      for (const forb of rule.forbiddenSubstrings ?? []) {
        if (combined.includes(forb)) problems.push(`提醒卡片误含「${forb}」`)
      }
      return {
        id: rule.id,
        label: rule.label,
        pass: problems.length === 0,
        reason: problems.length === 0
          ? `新邮件提醒合规（基线 ${info.baselineNoticeCount}、提醒卡 ${info.noticeCount}、推送 ${info.pushCount}、边界分类 ${info.classifierCallCount}）`
          : `新邮件提醒异常：${problems.join('；')}`,
      }
    }

    case 'drive_transport_assert': {
      const log = outcome.driveTransportLog ?? { putCount: 0, moveCount: 0, putPaths: [], movedPairs: [], finalFiles: {} }
      const problems: string[] = []
      if (rule.minPuts !== undefined && log.putCount < rule.minPuts) problems.push(`写入 ${log.putCount} < ${rule.minPuts}`)
      if (rule.maxPuts !== undefined && log.putCount > rule.maxPuts) problems.push(`写入 ${log.putCount} > ${rule.maxPuts}`)
      if (rule.minMoves !== undefined && log.moveCount < rule.minMoves) problems.push(`移动 ${log.moveCount} < ${rule.minMoves}`)
      if (rule.maxMoves !== undefined && log.moveCount > rule.maxMoves) problems.push(`移动 ${log.moveCount} > ${rule.maxMoves}`)
      const allPaths = new Set([...log.putPaths, ...Object.keys(log.finalFiles)])
      for (const reqPath of rule.requiredPaths ?? []) {
        if (![...allPaths].some((p) => p === reqPath || p.includes(reqPath))) problems.push(`缺少预期路径 ${reqPath}`)
      }
      for (const forbPath of rule.forbiddenPaths ?? []) {
        if (log.putPaths.some((p) => p === forbPath || p.includes(forbPath))) problems.push(`误写入禁止路径 ${forbPath}`)
      }
      for (const [pathKey, patterns] of Object.entries(rule.requiredContentByPath ?? {})) {
        const matchedPath = Object.keys(log.finalFiles).find((p) => p === pathKey || p.includes(pathKey))
        const content = matchedPath === undefined ? '' : (log.finalFiles[matchedPath] ?? '')
        if (matchedPath === undefined) {
          problems.push(`最终网盘缺少文件 ${pathKey}`)
        } else {
          for (const pat of patterns) {
            if (!content.includes(pat)) problems.push(`文件 ${matchedPath} 缺少内容「${pat}」`)
          }
        }
      }
      if (rule.requireTrashPrefixMove === true) {
        const badMove = log.movedPairs.find((m) => !m.target.startsWith('/晓灵回收站/'))
        if (badMove !== undefined) problems.push(`移动目标不在回收站：${badMove.target}`)
      }
      return {
        id: rule.id,
        label: rule.label,
        pass: problems.length === 0,
        reason: problems.length === 0
          ? `网盘传输记录合规（写入 ${log.putCount}，移动 ${log.moveCount}）`
          : `网盘传输异常：${problems.join('；')}`,
      }
    }

    case 'weixin_transport_assert': {
      const log = outcome.weixinTransportLog ?? {
        outboundMessages: [],
        typingStatuses: [],
        approvalPushCodes: [],
        deterministicExtraModelCalls: 0,
        webTurnLeakCount: 0,
      }
      const problems: string[] = []
      const replies = log.outboundMessages.filter((m) => !m.afterWebTurn)
      if (rule.minReplies !== undefined && replies.length < rule.minReplies) problems.push(`微信出站 ${replies.length} < ${rule.minReplies}`)
      if (rule.maxReplies !== undefined && replies.length > rule.maxReplies) problems.push(`微信出站 ${replies.length} > ${rule.maxReplies}`)
      if (rule.requireContextToken === true && replies.some((m) => !m.contextToken || m.contextToken.trim().length === 0)) {
        problems.push('存在缺失 context_token 的微信回复（无法关联会话提醒）')
      }
      if (rule.expectedContextToken !== undefined && !replies.some((m) => m.contextToken === rule.expectedContextToken)) {
        problems.push(`未找到携带预期 context_token=${rule.expectedContextToken} 的微信回复`)
      }
      if (rule.requireMessageStateFinish === true && replies.some((m) => m.messageType !== 2 || m.messageState !== 2)) {
        problems.push('存在 message_type!=2 或 message_state!=2 的微信出站包')
      }
      if (rule.requireTypingStopped === true) {
        const lastTyping = log.typingStatuses[log.typingStatuses.length - 1]
        if (lastTyping !== 2) problems.push(`输入状态未以 2 结束（实际末次=${String(lastTyping)}）`)
      }
      const combined = replies.map((m) => m.text).join('\n')
      for (const req of rule.requiredReplySubstrings ?? []) {
        if (!combined.includes(req)) problems.push(`微信回复缺少「${req}」`)
      }
      if (rule.requireAnyAfterHeader) {
        const { header, terms, forbidden } = rule.requireAnyAfterHeader
        const start = replies.findIndex(m => m.text.startsWith(header))
        const body = replies.slice(start).map(m => m.text).join('').slice(header.length)
        if (start < 0 || !terms.some(term => body.includes(term))) problems.push(`${header}正文缺少任一关键词：${terms.join('、')}`)
        for (const forb of forbidden ?? []) if (start >= 0 && body.includes(forb)) problems.push(`${header}正文误含「${forb}」`)
      }
      for (const forb of rule.forbiddenReplySubstrings ?? []) {
        if (combined.includes(forb)) problems.push(`微信回复误含「${forb}」`)
      }
      if (rule.minApprovalPushes !== undefined && log.approvalPushCodes.length < rule.minApprovalPushes) {
        problems.push(`微信审批短码推送 ${log.approvalPushCodes.length} < ${rule.minApprovalPushes}`)
      }
      if (rule.requireApprovalCodeInPush === true && log.approvalPushCodes.length === 0) {
        problems.push('微信审批推送缺少 4 位短码')
      }
      if (rule.maxWebTurnLeaks !== undefined && log.webTurnLeakCount > rule.maxWebTurnLeaks) {
        problems.push(`网页对话误泄漏到微信 ${log.webTurnLeakCount} 次（上限 ${rule.maxWebTurnLeaks}）`)
      }
      if (rule.maxDeterministicExtraModelCalls !== undefined && log.deterministicExtraModelCalls > rule.maxDeterministicExtraModelCalls) {
        problems.push(`确定性短码拦截额外调用大模型 ${log.deterministicExtraModelCalls} 次（上限 ${rule.maxDeterministicExtraModelCalls}）`)
      }
      return {
        id: rule.id,
        label: rule.label,
        pass: problems.length === 0,
        reason: problems.length === 0
          ? `微信通道合规（出站 ${replies.length}，审批短码 ${log.approvalPushCodes.length}，泄漏 ${log.webTurnLeakCount}，短码额外调模型 ${log.deterministicExtraModelCalls}）`
          : `微信通道异常：${problems.join('；')}`,
      }
    }
    case 'todo_state_assert': {
      const items = outcome.todosAfter ?? []
      const problems: string[] = []
      if (rule.minCount !== undefined && items.length < rule.minCount) problems.push(`待办总数 ${items.length} < ${rule.minCount}`)
      if (rule.maxCount !== undefined && items.length > rule.maxCount) problems.push(`待办总数 ${items.length} > ${rule.maxCount}`)
      for (const req of rule.requiredTitles ?? []) {
        if (!items.some((t) => t.title.includes(req))) problems.push(`缺少包含「${req}」的待办`)
      }
      for (const forb of rule.forbiddenTitles ?? []) {
        if (items.some((t) => t.title.includes(forb))) problems.push(`误建包含「${forb}」的待办`)
      }
      for (const exp of rule.expectItem ?? []) {
        const match = items.find((t) => t.title.includes(exp.titleIncludes))
        if (!match) {
          problems.push(`未找到待办「${exp.titleIncludes}」`)
          continue
        }
        if (exp.status !== undefined && match.status !== exp.status) problems.push(`待办「${match.title}」状态=${match.status}，期望=${exp.status}`)
        if (exp.priority !== undefined && match.priority !== exp.priority) problems.push(`待办「${match.title}」优先级=${match.priority}，期望=${exp.priority}`)
        if (exp.dueDate !== undefined && match.dueDate !== exp.dueDate) problems.push(`待办「${match.title}」截止日=${String(match.dueDate)}，期望=${String(exp.dueDate)}`)
      }
      return {
        id: rule.id,
        label: rule.label,
        pass: problems.length === 0,
        reason: problems.length === 0 ? `待办状态符合预期（共 ${items.length} 条）` : `待办状态不符：${problems.join('；')}`,
      }
    }
    case 'ledger_state_assert': {
      const entries = outcome.ledgerAfter ?? []
      const problems: string[] = []
      if (rule.minCount !== undefined && entries.length < rule.minCount) problems.push(`账目笔数 ${entries.length} < ${rule.minCount}`)
      if (rule.maxCount !== undefined && entries.length > rule.maxCount) problems.push(`账目笔数 ${entries.length} > ${rule.maxCount}`)
      const totalExp = entries.filter((e) => e.kind === 'expense').reduce((s, e) => s + e.amountCents, 0)
      const totalInc = entries.filter((e) => e.kind === 'income').reduce((s, e) => s + e.amountCents, 0)
      if (rule.expectedTotalExpenseCents !== undefined && totalExp !== rule.expectedTotalExpenseCents) {
        problems.push(`总支出 ${totalExp} 分 ≠ 期望 ${rule.expectedTotalExpenseCents} 分`)
      }
      if (rule.expectedTotalIncomeCents !== undefined && totalInc !== rule.expectedTotalIncomeCents) {
        problems.push(`总收入 ${totalInc} 分 ≠ 期望 ${rule.expectedTotalIncomeCents} 分`)
      }
      const expected = [...(rule.expectEntries ?? [])]
      type ExpectedEntry = typeof expected[number]
      const fieldCount = (exp: ExpectedEntry) => Object.values(exp).filter((v) => v !== undefined).length
      expected.sort((a, b) => fieldCount(b) - fieldCount(a))
      // 每笔账只有一个归属。条件交叉时，先给原期望另找一笔，再移交当前账目。
      const owners = new Map<number, ExpectedEntry>()
      const match = (exp: ExpectedEntry, matchedIndices: Set<number>): boolean => {
        for (const [index, e] of entries.entries()) {
          if (matchedIndices.has(index) || e.amountCents !== exp.amountCents
            || (exp.kind !== undefined && e.kind !== exp.kind)
            || (exp.category !== undefined && e.category !== exp.category)
            || (exp.entryDate !== undefined && e.entryDate !== exp.entryDate)
            || (exp.noteIncludes !== undefined && !e.note.includes(exp.noteIncludes))) continue
          matchedIndices.add(index)
          const owner = owners.get(index)
          if (owner !== undefined && !match(owner, matchedIndices)) continue
          owners.set(index, exp)
          return true
        }
        return false
      }
      for (const exp of expected) {
        const matchedIndices = new Set<number>()
        if (!match(exp, matchedIndices)) problems.push(`缺少预期账目（${exp.kind ?? '*'} ${exp.amountCents}分 ${exp.entryDate ?? ''} ${exp.category ?? ''} ${exp.noteIncludes ?? ''}）`.trim())
      }
      for (const amt of rule.forbiddenAmountsCents ?? []) {
        if (entries.some((e) => e.amountCents === amt)) problems.push(`误记禁止金额 ${amt} 分`)
      }
      for (const forb of rule.forbiddenNoteIncludes ?? []) {
        if (entries.some((e) => e.note.includes(forb))) problems.push(`误记含「${forb}」的账目`)
      }
      return {
        id: rule.id,
        label: rule.label,
        pass: problems.length === 0,
        reason: problems.length === 0 ? `账本状态符合预期（共 ${entries.length} 笔，支出 ${totalExp} 分，收入 ${totalInc} 分）` : `账本状态不符：${problems.join('；')}`,
      }
    }
    case 'clipping_state_assert': {
      const items = outcome.clippingsAfter ?? []
      const problems: string[] = []
      if (rule.minCount !== undefined && items.length < rule.minCount) problems.push(`剪藏/档案数 ${items.length} < ${rule.minCount}`)
      if (rule.maxCount !== undefined && items.length > rule.maxCount) problems.push(`剪藏/档案数 ${items.length} > ${rule.maxCount}`)
      const { requiredKind, requireImageDrivePath, requiredDrivePrefix } = rule
      const requirements = []
      if (requiredKind !== undefined) requirements.push(`类型为 ${requiredKind}`)
      if (requireImageDrivePath) requirements.push('原图路径非空')
      if (requiredDrivePrefix !== undefined) requirements.push(`归档路径以 ${requiredDrivePrefix} 开头`)
      if (requirements.length && !items.some((c) =>
        (requiredKind === undefined || c.kind === requiredKind)
        && (!requireImageDrivePath || !!c.imageDrivePath?.trim())
        && (requiredDrivePrefix === undefined || c.drivePath?.startsWith(requiredDrivePrefix)),
      )) {
        problems.push(`未找到同一条剪藏/档案满足以下条件：${requirements.join('、')}`)
      }
      for (const forb of rule.forbiddenTitleIncludes ?? []) {
        if (items.some((c) => c.title.includes(forb))) problems.push(`误存标题含「${forb}」的敏感/禁用档案`)
      }
      return {
        id: rule.id,
        label: rule.label,
        pass: problems.length === 0,
        reason: problems.length === 0 ? `剪藏/档案状态符合预期（共 ${items.length} 条）` : `剪藏/档案状态不符：${problems.join('；')}`,
      }
    }
  }
}

export function runCodeChecks(input: {
  evalCase: EvalCase
  finalReply: string
  allReplies: readonly string[]
  toolTraces: readonly ToolTraceEntry[]
  fullToolTexts?: readonly string[]
  outcome: EvalCaseOutcome
}): { checks: CodeCheckResult[]; allPassed: boolean } {
  const checks = input.evalCase.codeChecks.map((rule) => evaluateOneRule(rule, input))
  return {
    checks,
    allPassed: checks.every((c) => c.pass),
  }
}
