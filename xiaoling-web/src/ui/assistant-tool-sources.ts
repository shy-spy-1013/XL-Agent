import { assistantWaitingMood, toolState } from './assistant-waiting-mood.ts'
import { executionRouteOf, type ModelCatalogLike } from '../store/send-route.ts'
import type { ToolEvidenceView } from './basic-work.ts'
import type { ToolActivityView } from './conversation-projection.ts'

export interface AssistantWebSource {
  title: string
  url: string
  siteName: string
}

export interface AssistantWebSourcesSummary {
  searchCount: number
  fetchCount: number
  sources: AssistantWebSource[]
  /** 仅记录失败的联网检索原始错误；供「技术细节」默认折叠展示。 */
  searchFailures: string[]
}

const SEARCH_TOOL_NAMES = new Set(['web_search', 'search_web'])
const FETCH_TOOL_NAMES = new Set(['browse_web', 'web_fetch', 'fetch_url', 'read_url', 'fetch'])

function normalizeToolName(name: string): string {
  return name.trim().toLowerCase().replace(/[-.]/gu, '_')
}

function safeHttpUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw.trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null
  } catch {
    return null
  }
}

function siteNameFromUrl(parsed: URL): string {
  return parsed.hostname.replace(/^www\./iu, '') || parsed.hostname
}

/** 解析日常助手 `web_search` 的 render 文本中的编号结果（`1. 标题\n   URL: https://...`）。 */
function parseAssistantRenderedSearchResults(resultText: string): Array<{ title: string; url: string }> {
  const items: Array<{ title: string; url: string }> = []
  const lines = resultText.replace(/\r\n/gu, '\n').split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const titleMatch = /^\s*\d+\.\s+(.+?)\s*$/u.exec(line)
    if (titleMatch === null) continue
    const nextLine = lines[index + 1] ?? ''
    const urlMatch = /^\s+URL:\s+(https?:\/\/\S+)\s*$/u.exec(nextLine)
    if (urlMatch === null) continue
    const title = (titleMatch[1] ?? '').trim()
    const url = (urlMatch[1] ?? '').trim()
    if (url.length > 0) {
      items.push({ title, url })
      index += 1
    }
  }
  return items
}

function parseAssistantFetchTitle(resultText: string): string | null {
  const match = /^标题：(.+)$/mu.exec(resultText.replace(/\r\n/gu, '\n'))
  return match === null ? null : (match[1]?.trim() || null)
}

function parseAssistantSearchStatusError(resultText: string): string | null {
  const match = /^状态异常：(.+)$/mu.exec(resultText.replace(/\r\n/gu, '\n'))
  return match === null ? null : (match[1]?.trim() || null)
}

/**
 * 从一轮工具活动与证据里提取并去重联网搜索/抓取来源（只读纯函数）。
 * 严禁伪造未在工具结果出现过的链接。
 */
export function extractAssistantWebSources(
  activities: readonly ToolActivityView[],
  evidence: readonly ToolEvidenceView[] = [],
): AssistantWebSourcesSummary | null {
  const evidenceById = new Map(evidence.map((item) => [item.callId, item]))
  let searchCount = 0
  let fetchCount = 0
  const byUrl = new Map<string, AssistantWebSource>()
  const searchFailures: string[] = []
  const seenFailures = new Set<string>()

  const pushSource = (rawUrl: string, rawTitle: string | null | undefined): void => {
    const parsed = safeHttpUrl(rawUrl)
    if (parsed === null) return
    const url = parsed.toString()
    const siteName = siteNameFromUrl(parsed)
    const cleanedTitle = (rawTitle ?? '').trim()
    const existing = byUrl.get(url)
    if (existing === undefined) {
      byUrl.set(url, {
        title: cleanedTitle.length > 0 ? cleanedTitle : siteName,
        url,
        siteName,
      })
      return
    }
    if (existing.title === existing.siteName && cleanedTitle.length > 0) {
      existing.title = cleanedTitle
    }
  }

  const pushFailure = (raw: string | null | undefined): void => {
    const cleaned = (raw ?? '').trim()
    const message = cleaned.length > 0 ? cleaned : '联网搜索请求失败'
    if (seenFailures.has(message)) return
    seenFailures.add(message)
    searchFailures.push(message)
  }

  for (const activity of activities) {
    const name = normalizeToolName(activity.toolName)
    const ev = evidenceById.get(activity.callId)
    if (SEARCH_TOOL_NAMES.has(name)) {
      searchCount += 1
      const renderedError = activity.resultText === undefined ? null : parseAssistantSearchStatusError(activity.resultText)
      const isFailure = activity.status === 'FAILED'
        || ev?.outcome === 'failed'
        || ev?.outcome === 'timeout'
        || ev?.outcome === 'not-configured'
        || ev?.outcome === 'blocked'
        || renderedError !== null
      if (isFailure) {
        pushFailure(activity.errorSummary ?? renderedError ?? ev?.reason)
      }
      if (activity.resultText !== undefined) {
        for (const item of parseAssistantRenderedSearchResults(activity.resultText)) {
          pushSource(item.url, item.title)
        }
      }
      if (ev?.webSearch !== null && ev?.webSearch !== undefined) {
        for (const item of ev.webSearch.results) {
          pushSource(item.url, item.title)
        }
      }
      continue
    }

    if (FETCH_TOOL_NAMES.has(name)) {
      fetchCount += 1
      if (activity.status === 'SUCCEEDED') {
        const browsed = name === 'browse_web'
          ? /^\[UNTRUSTED_TOOL_OUTPUT\] browse_web (https?:\/\/\S+)/u.exec(activity.resultText ?? '')?.[1]
          : undefined
        const url = browsed ?? activity.sourceUrl ?? ev?.webFetch?.url
        if (url !== undefined && url !== null) {
          const title = (activity.resultText === undefined ? null : parseAssistantFetchTitle(activity.resultText))
            ?? ev?.webFetch?.title
          pushSource(url, title)
        }
      }
    }
  }

  if (searchCount === 0 && fetchCount === 0) return null
  return {
    searchCount,
    fetchCount,
    sources: [...byUrl.values()],
    searchFailures,
  }
}

/** 回答进行中时顶部只显示的一行浅灰状态文案；没有工具活动则返回 null。 */
export function liveAssistantToolStatusText(activities: readonly ToolActivityView[]): string | null {
  if (activities.length === 0) return null
  const running = [...activities].reverse().find((activity) => activity.status === 'RUNNING')
  const target = running ?? activities.at(-1)
  if (target === undefined) return null
  const name = normalizeToolName(target.toolName)
  const label = target.resourceLabel.trim()
  const queryPreview = label.length > 48 ? `${label.slice(0, 48)}…` : label
  if (name === 'browse_web') {
    if (target.status === 'FAILED') return '网页未能打开，正在整理回答…'
    if (target.status !== 'RUNNING') return '已浏览网页，正在整理回答…'
    const site = safeHttpUrl(target.sourceUrl ?? label)
    return site ? `正在浏览网页：${siteNameFromUrl(site)}…` : '正在浏览网页…'
  }
  if (target.status === 'RUNNING') {
    if (SEARCH_TOOL_NAMES.has(name)) {
      return queryPreview.length > 0 ? `正在联网搜索：${queryPreview}…` : '正在联网搜索…'
    }
    if (FETCH_TOOL_NAMES.has(name)) {
      if (queryPreview.length > 0) {
        const parsed = safeHttpUrl(queryPreview)
        return `正在读取网页：${parsed === null ? queryPreview : siteNameFromUrl(parsed)}…`
      }
      return '正在读取网页…'
    }
    if (toolState(name) === 'mail' || toolState(name) === 'daily') return assistantWaitingMood(name, '').text
    if (name === 'save_memory') return '正在记住你的偏好…'
    if (name === 'search_memory') return '正在查找个人记忆…'
    if (name === 'forget_memory') return '正在整理个人记忆…'
    if (name === 'read_session_event') return '正在回顾之前的对话细节…'
    if (name === 'read_attachment') {
      return queryPreview.length > 0 ? `正在读取 ${queryPreview}…` : '正在读取文件内容…'
    }
    if (target.actionSummary.startsWith('调用工具')) return '正在处理'
    return queryPreview.length > 0 ? `正在${target.actionSummary}：${queryPreview}…` : `正在${target.actionSummary}…`
  }

  if (SEARCH_TOOL_NAMES.has(name)) {
    return queryPreview.length > 0 ? `正在整理「${queryPreview}」的搜索结果…` : '正在整理搜索结果…'
  }
  if (FETCH_TOOL_NAMES.has(name)) return '已读取参考网页，正在整理回答…'
  if (name === 'save_memory' || name === 'search_memory' || name === 'forget_memory') {
    return '正在结合个人记忆组织回答…'
  }
  if (name === 'read_session_event') {
    return '正在结合之前的对话组织回答…'
  }
  if (name === 'read_attachment') {
    return queryPreview.length > 0 ? `已读取 ${queryPreview}，正在整理回答…` : '已读取文件，正在整理回答…'
  }
  return '正在整理回答…'
}

function isVisualFileReadResult(resultText: string | undefined): boolean {
  return typeof resultText === 'string' && /【本段包含\s+\d+\s+张图片/u.test(resultText)
}

export function extractAssistantFileReadActivities(activities: readonly ToolActivityView[]): string[] {
  const labels: string[] = []
  const seen = new Set<string>()
  for (const activity of activities) {
    if (normalizeToolName(activity.toolName) !== 'read_attachment') continue
    if (activity.status !== 'SUCCEEDED') continue
    const label = activity.resourceLabel.trim()
    const isVisual = isVisualFileReadResult(activity.resultText)
    const line = isVisual
      ? (label.length > 0 ? `查看了 ${label}（图片）` : '查看了文件图片')
      : (label.length > 0 ? `读取了 ${label}` : '读取了文件内容')
    if (seen.has(line)) continue
    seen.add(line)
    labels.push(line)
  }
  return labels
}

/** 回答完成后正文下方的去重来源汇总文案（统一用「参考」，不用「引用」）。 */
export function formatAssistantSourcesLabel(summary: AssistantWebSourcesSummary): string {
  const uniqueSites: string[] = []
  const seen = new Set<string>()
  for (const source of summary.sources) {
    if (seen.has(source.siteName)) continue
    seen.add(source.siteName)
    uniqueSites.push(source.siteName)
  }
  const sitePreview = uniqueSites.slice(0, 2).join('、')
  if (summary.searchCount > 0 && summary.sources.length > 0) {
    return summary.sources.length >= 2
      ? `联网搜索 ${summary.searchCount} 次 · 参考：${sitePreview} 等 ${summary.sources.length} 个网页`
      : `联网搜索 ${summary.searchCount} 次 · 参考：${sitePreview}（1 个网页）`
  }
  if (summary.fetchCount > 0 && summary.sources.length > 0) {
    return summary.sources.length >= 2
      ? `读取网页 ${summary.fetchCount} 次 · 参考：${sitePreview} 等 ${summary.sources.length} 个网页`
      : `读取网页 ${summary.fetchCount} 次 · 参考：${sitePreview}（1 个网页）`
  }
  if (summary.searchCount > 0) {
    return `联网搜索 ${summary.searchCount} 次 · 未找到相关网页`
  }
  return `读取网页 ${summary.fetchCount} 次`
}

/**
 * 设置页当前使用标记、聊天额度和识图能力共用同一模型。
 *
 * 优先级：未创建会话前的暂选模型 → 目录生效项 → 路由解析（会话选择 / 工作区 / 部署默认）→ 目录第一项，
 * 只要目录有模型就始终返回真实模型条目（不再在会话中退回成「默认模型」）。
 */
export function resolveAssistantSelectedModel<TModel extends { routeId: string; provider: string; model: string }>(input: {
  catalog: (Omit<ModelCatalogLike, 'models'> & { models: readonly TModel[]; effective?: { routeId: string } | null }) | null | undefined
  pendingRouteId: string | null
}): TModel | null {
  const catalog = input.catalog
  if (catalog === null || catalog === undefined || catalog.models.length === 0) return null
  if (input.pendingRouteId !== null && input.pendingRouteId.length > 0) {
    const pendingHit = catalog.models.find(
      (model) => model.routeId === input.pendingRouteId || `${model.provider}/${model.model}` === input.pendingRouteId,
    )
    if (pendingHit !== undefined) return pendingHit
  }
  // 新目录可直接指明生效路由，现有晓灵服务端仍返回 selection 和默认路由。
  const routeId = catalog.effective?.routeId
  const effective = routeId && catalog.models.find(model => model.routeId === routeId)
  if (effective) return effective
  const resolved = executionRouteOf(catalog as unknown as ModelCatalogLike)
  if (resolved.kind === 'known') {
    const route = resolved.route
    const resolvedHit = catalog.models.find(
      (model) =>
        model.routeId === route.routeId
        || (model.provider === route.provider && model.model === route.model),
    )
    if (resolvedHit !== undefined) return resolvedHit
  }
  const selection = catalog.selection
  if (selection !== null && selection !== undefined) {
    const selectionHit = catalog.models.find(
      (model) =>
        model.routeId === selection.routeId
        || (model.provider === selection.provider && model.model === selection.model),
    )
    if (selectionHit !== undefined) return selectionHit
  }
  return catalog.models[0] ?? null
}
