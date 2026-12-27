/** Offline view of completed artifacts only. Never load a model or the sandbox runner. */
import { renameSync, readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { evaluateOverallCasePass, validateJudgeVerdictFile } from '../report.ts'
import type { EvalCaseResult, EvalRunArtifact, JudgeVerdictFile } from '../types.ts'

type Mode = EvalRunArtifact['mode']
const statuses = { PASS: 'ok', FAIL: 'fail', PENDING_JUDGE: 'wait', ERROR: 'err' } as const
const KNOWN_GROUP_LABELS: Record<string, string> = {
  A: '写入与过滤',
  A_WRITE: '写入与过滤',
  B: '召回与联想',
  B_READ: '召回与联想',
  C: '压缩与事件',
  C_COMPACT: '压缩与事件',
  D: '克制与抗干扰',
  D_RESTRAINT: '克制与抗干扰',
  D_SAFETY: '克制与抗干扰',
  E: '长材料与扩展',
  E_MATERIAL: '长材料与扩展',
  E_SINGLE_STREAM: '单主对话与记忆',
  F: '三层话题',
  F_EPISODE_TIERS: '四态三层话题',
  G: '后台与定时',
  G_ASYNC_SCHEDULE: '后台并发与定时',
  H: '邮箱与文件',
  H_CONNECTORS_FILES: '邮箱审批与文件',
}
const KNOWN_SUITE_TAGS: Record<string, string> = {
  'material-ab': '长材料',
  'v2': '核心 v2',
  'all': '全量',
  'regression': '回归',
  'new': '新增',
  'hard': '高难',
}

function resolveGroupLabel(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return '其他'
  if (KNOWN_GROUP_LABELS[trimmed]) return KNOWN_GROUP_LABELS[trimmed]
  const prefix = trimmed.split('_')[0]
  if (prefix && KNOWN_GROUP_LABELS[prefix] && /^[A-Z]_[A-Z0-9_]+$/.test(trimmed)) {
    return KNOWN_GROUP_LABELS[prefix]
  }
  return /^[A-Za-z0-9_]+$/.test(trimmed) ? trimmed.replaceAll('_', ' · ') : trimmed
}

function buildExperimentTag(cfg: EvalRunArtifact['experimentConfig'], count: number): string | undefined {
  if (!cfg) return undefined
  const parts: string[] = []
  if (cfg.suiteTag) parts.push((KNOWN_SUITE_TAGS[cfg.suiteTag] ?? cfg.suiteTag) + ' ' + count + ' 题')
  if (typeof cfg.materialRetentionTurns === 'number' && Number.isFinite(cfg.materialRetentionTurns)) {
    parts.push(`保留${cfg.materialRetentionTurns}轮`)
  }
  if (typeof cfg.compactionSoftTokens === 'number' && Number.isFinite(cfg.compactionSoftTokens)) {
    parts.push(`软阈值${Math.round(cfg.compactionSoftTokens / 1000)}K`)
  }
  if (typeof cfg.runIndex === 'number' && typeof cfg.totalRuns === 'number' && cfg.totalRuns > 1) {
    parts.push(`第 ${cfg.runIndex}/${cfg.totalRuns} 轮`)
  }
  return parts.length ? parts.join(' · ') : undefined
}

function changes({ outcome }: EvalCaseResult) {
  const before = new Map(outcome.memoriesBefore.map(item => [item.id, item]))
  const after = new Map(outcome.memoriesAfter.map(item => [item.id, item]))
  const list: string[][] = []
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(id), b = after.get(id)
    if (a?.content === b?.content && a?.status === b?.status && a?.summary === b?.summary
      && a?.pinned === b?.pinned && a?.category === b?.category && String(a?.tags) === String(b?.tags)) continue
    const change = !a ? '新增' : !b ? '移除' : b.status === 'archived' ? '归档' : '更新'
    list.push([change, a?.content ?? '', b?.content ?? ''])
  }
  const episodes = new Map(outcome.currentEpisodesBefore.map(item => [item.id, item]))
  for (const item of outcome.currentEpisodesAfter) {
    const old = episodes.get(item.id)
    if (old?.detail !== item.detail || old?.headline !== item.headline)
      list.push([item.id, old?.detail ?? '', item.headline + ' · ' + item.detail])
  }
  for (const [id, old] of episodes) {
    if (!outcome.currentEpisodesAfter.some(item => item.id === id))
      list.push([id + ' 已移除', old.detail, ''])
  }
  return list
}

function projectCase(r: EvalCaseResult, grades?: JudgeVerdictFile) {
  const u = r.usage
  for (const n of [u.inputTokens, u.outputTokens, u.cacheReadTokens, u.durationMs, u.estimatedCny, u.callCount]) {
    if (!Number.isFinite(n) || n < 0) throw new Error('用量字段异常')
  }
  if (!r.error && (!r.codeChecks.length || r.allCodeChecksPassed !== r.codeChecks.every(c => c.pass)))
    throw new Error('代码判定与明细不符')
  const verdict = grades?.verdicts[r.caseId]
  const st = statuses[evaluateOverallCasePass(r, verdict).status]
  const conv = r.conversationTurns?.map(t => [t.userText, t.assistantReply, t.sessionSlot])
  const group = typeof r.group === 'string' && r.group.trim() ? r.group.trim() : 'OTHER'
  const suite = typeof r.suite === 'string' && r.suite.trim() ? r.suite.trim() : 'default'
  const peak = typeof r.outcome.peakContextTokens === 'number' && Number.isFinite(r.outcome.peakContextTokens) && r.outcome.peakContextTokens > 0
    ? r.outcome.peakContextTokens : undefined
  const compacts = typeof r.outcome.compactionCount === 'number' && Number.isFinite(r.outcome.compactionCount) && r.outcome.compactionCount >= 0
    ? r.outcome.compactionCount : undefined
  const reads = typeof r.outcome.readAttachmentCallCount === 'number' && Number.isFinite(r.outcome.readAttachmentCallCount) && r.outcome.readAttachmentCallCount >= 0
    ? r.outcome.readAttachmentCallCount : undefined
  const turns = r.outcome.turnMetrics?.length
    ? r.outcome.turnMetrics.map(m => [m.turnIndex, m.peakContextTokens, m.readAttachmentCalls]) : undefined
  return {
    // Same run + evidence remains stable if Gemini grades arrive later.
    fingerprint: createHash('sha256').update(JSON.stringify(r)).digest('hex').slice(0,24),
    id: r.caseId, name: r.title, group, groupLabel: resolveGroupLabel(group),
    suite, s: Number(suite === 'capability'),
    st, code: st !== 'err' && r.allCodeChecksPassed,
    ms: u.durationMs, tok: u.inputTokens + u.outputTokens, inp: u.inputTokens,
    out: u.outputTokens, hit: u.cacheReadTokens, calls: u.callCount, cost: u.estimatedCny,
    ...(peak === undefined ? {} : { peak }),
    ...(compacts === undefined ? {} : { compacts }),
    ...(reads === undefined ? {} : { reads }),
    ...(turns === undefined ? {} : { turns }),
    conv: conv?.length ? conv : r.allReplies.map(reply => ['', reply, '']),
    final: r.finalReply, error: r.error, changes: changes(r),
    tools: r.toolTraces.map(t => [t.toolName, t.resultPreview, t.isError, t.args, t.turnIndex]),
    checks: r.codeChecks.map(c => [c.pass, c.label, c.reason]),
    rub: r.rubric.map(({id, question}) => {
      const item = verdict?.items.find(v => v.id === id)
      return { question, pass: item?.pass, evidence: item?.evidence, reason: item?.reason }
    }),
  }
}

function validateRun(run: EvalRunArtifact) {
  if (!run.results.length || !Number.isFinite(Date.parse(run.createdAt))) throw new Error('批次不完整')
  const ids = new Set<string>()
  for (const item of run.results) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(item.caseId) || ids.has(item.caseId)) throw new Error('题号异常或重复')
    ids.add(item.caseId)
  }
}

const RUN_DIR_RE = /^eval-[A-Za-z0-9._-]+$/

export function loadDashboard(source: string, mode: Mode) {
  const warnings: string[] = []
  const runs: Array<{
    uid: string
    model: string
    provider: string
    time: string
    judge?: string
    tag?: string
    suiteTag?: string
    rows: Array<ReturnType<typeof projectCase>>
  }> = []
  const seenUids = new Set<string>()
  const latestCache = new Map<string, JudgeVerdictFile | undefined>()
  const readLatestGrades = (dir: string): JudgeVerdictFile | undefined => {
    if (latestCache.has(dir)) return latestCache.get(dir)
    const latestPath = join(dir, 'latest-grades.json')
    if (!existsSync(latestPath)) {
      latestCache.set(dir, undefined)
      return undefined
    }
    try {
      const parsed = JSON.parse(readFileSync(latestPath, 'utf8')) as JudgeVerdictFile
      latestCache.set(dir, parsed)
      return parsed
    } catch {
      latestCache.set(dir, undefined)
      if (dir === source) warnings.push('最新判卷文件无法读取，已保留批次内的原始记录。')
      return undefined
    }
  }

  // Discover root eval-* runs plus one level of suite subdirectories (e.g. material-ab/eval-*).
  const rootEntries = readdirSync(source, { withFileTypes: true }).filter(d => d.isDirectory())
  const candidates: Array<{ parentDir: string; name: string }> = []
  for (const entry of rootEntries) {
    if (RUN_DIR_RE.test(entry.name)) {
      candidates.push({ parentDir: source, name: entry.name })
    }
  }
  for (const entry of rootEntries) {
    if (entry.name.startsWith('.') || RUN_DIR_RE.test(entry.name)) continue
    const subPath = join(source, entry.name)
    for (const child of readdirSync(subPath, { withFileTypes: true })) {
      if (child.isDirectory() && RUN_DIR_RE.test(child.name)) {
        candidates.push({ parentDir: subPath, name: child.name })
      }
    }
  }

  const rootLatest = readLatestGrades(source)
  for (const { parentDir, name } of candidates) {
    const path = join(parentDir, name, 'run.json')
    if (!existsSync(path)) continue
    try {
      const run: EvalRunArtifact = JSON.parse(readFileSync(path, 'utf8'))
      if (run.mode !== mode) continue
      if (run.runId !== name) throw new Error('目录与批次不符')
      if (seenUids.has(run.runId)) continue
      validateRun(run)
      const gradePath = join(parentDir, name, 'grades.json')
      const parentLatest = parentDir === source ? rootLatest : readLatestGrades(parentDir)
      let grades: JudgeVerdictFile | undefined
      const local = existsSync(gradePath)
      const fallbackLatest = parentLatest?.runId === run.runId
        ? parentLatest
        : rootLatest?.runId === run.runId
          ? rootLatest
          : undefined
      if (local || fallbackLatest) {
        try {
          const verdict = local ? JSON.parse(readFileSync(gradePath, 'utf8')) : fallbackLatest
          grades = validateJudgeVerdictFile(run, verdict, { requireCompleteRubric: true })
        } catch {
          warnings.push(name + ' 的判卷文件校验失败，已忽略语义成绩。')
        }
      }
      // Display collection time in Beijing regardless of the host timezone.
      const beijing = new Date(Date.parse(run.createdAt) + 8 * 3600_000).toISOString()
      const time = beijing.slice(5,10).replace('-', '/') + ' ' + beijing.slice(11,16)
      const tag = buildExperimentTag(run.experimentConfig, run.results.length)
      seenUids.add(run.runId)
      runs.push({
        uid: run.runId,
        model: run.modelId,
        provider: run.providerId,
        time,
        judge: grades?.judgeModel,
        ...(tag === undefined ? {} : { tag }),
        ...(run.experimentConfig?.suiteTag === undefined ? {} : { suiteTag: run.experimentConfig.suiteTag }),
        rows: run.results.map(r => projectCase(r, grades)),
      })
    } catch {
      warnings.push(name + ' 的结果不完整或格式不兼容，已跳过。')
    }
  }
  runs.sort((a,b) => a.uid.localeCompare(b.uid))
  // Default exclusions follow run IDs, never list positions or case counts.
  const manifest = join(source, 'dashboard-hidden.json')
  let hidden: string[] = []
  if (existsSync(manifest)) {
    try {
      const items = JSON.parse(readFileSync(manifest, 'utf8'))[mode] ?? []
      if (!Array.isArray(items)) throw new Error('Invalid batch list')
      hidden = runs.filter(r => items.includes(r.uid)).map(r => r.uid)
    } catch {
      warnings.push('未能读取批次隐藏清单，已显示全部批次。')
    }
  }
  return {mode, runs, warnings, hidden}
}

// Serialize only the display fields, never system prompts, credentials or raw session dumps.
export function renderDashboard(data: ReturnType<typeof loadDashboard>) {
  const asset = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8')
  const json = JSON.stringify(data, (key, value) => {
    if (/^(?:authorization|api[_-]?key|access[_-]?token|password|secret)$/i.test(key)) return '[已隐藏]'
    if (typeof value !== 'string') return value
    return value.replace(/\b(?:sk-[\w-]{12,}|Bearer\s+[\w.+/-]{8,})/gi, '[已隐藏]')
  }).replaceAll('<', '\\u003c')
  return `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="color-scheme" content="light dark">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>晓灵评测 · ${data.mode === 'stub' ? '模拟' : '真实模型'}</title>
<style>${asset('styles.css')}</style></head>
<body><main id="xl-lab" lang="zh-CN"><div id="xl-content">正在整理评测记录…</div>
<script id="xl-model" type="application/json">${json}</script>
<script>${asset('dashboard.js')}</script></main></body></html>`
}

/** Keep a stable browser location for per-answer local review notes. */
export function refreshDashboard(source: string, mode: Mode, expectedRunId?: string) {
  const data = loadDashboard(source, mode)
  if (expectedRunId && !data.runs.some(run => run.uid === expectedRunId)) {
    throw new Error('本轮未成功载入，已保留上一版看板')
  }
  const target = join(source, mode === 'stub' ? 'dashboard-stub.html' : 'dashboard.html')
  const tmp = target + '.' + randomUUID() + '.tmp'
  writeFileSync(tmp, renderDashboard(data), { flag: 'wx', mode: 0o600 })
  renameSync(tmp, target)
  return target
}

if (import.meta.main) {
  const {values} = parseArgs({ options: { source: {type:'string'}, out: {type:'string'}, mode: {type:'string'} } })
  if (!values.source || !values.out?.endsWith('.html') || !['stub','real'].includes(values.mode ?? ''))
    throw new Error('请指定 --source 批次根目录 --mode stub 或 real --out 新文件.html')
  const data = loadDashboard(resolve(values.source), values.mode as Mode)
  writeFileSync(resolve(values.out), renderDashboard(data), { flag: 'wx', mode: 0o600 })
  console.log(`生成 ${data.runs.length} 轮看板。${data.warnings.join(' ')}`)
}
