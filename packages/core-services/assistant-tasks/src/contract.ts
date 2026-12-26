import type { SessionFileView } from '@personal/session-files/contract'

/**
 * 阶段 1a · 晓灵后台长任务前后端共享契约（纯类型与纯函数，无 Node 依赖）。
 */

export const ASSISTANT_TASK_NOTICE_RECORD_TYPE = 'plugin:personal/background-task-notice' as const

export const ASSISTANT_TASK_TOOL_NAMES = [
  'start_background_task',
  'steer_background_task',
  'list_background_tasks',
  'get_background_task',
  'cancel_background_task',
] as const

export const ASSISTANT_TASK_WORKER_SETTING_KEY = 'assistant.bg_task_id' as const
export const ASSISTANT_TASK_SOURCE_SESSION_SETTING_KEY = 'assistant.bg_task_source_session' as const

export const DEFAULT_MAX_BG_TASK_STEPS = 40
export const DEFAULT_MAX_BG_TASK_CONCURRENCY = 3
export const DEFAULT_BG_TASK_TIMEOUT_MS = 10 * 60 * 1000

export type TaskDispatchReceipt = {
  readonly sessionId: string
  readonly turn: number | null
  readonly taskId: string
  readonly title: string
} & (
  | { readonly operation: 'start' }
  | { readonly operation: 'steer'; readonly mode: 'queued-updated' | 'steered-running' | 'continued-after-done' | 'restarted'; readonly deliveredToLiveWorker: boolean }
)

export interface ResearchBudget {
  readonly coverage: number
  readonly converge: number
  readonly limit: number
  readonly maxStale: number
  /** 从任务开始到联网调研转入收尾的软时限，不改变任务总超时。 */
  readonly wrapUpAfterMs: number
}

export const DEFAULT_RESEARCH_BUDGET: ResearchBudget = {
  coverage: 8, converge: 12, limit: 16, maxStale: 4, wrapUpAfterMs: 3 * 60 * 1000,
}

export interface WorkerResearchOptions {
  readonly budget?: Partial<ResearchBudget>
  readonly startedAt: number
  readonly timeoutMs: number
  readonly now: () => number
}

export type AssistantTaskStatus = 'queued' | 'running' | 'waiting_approval' | 'done' | 'failed' | 'cancelled'
export type AssistantTaskSource = 'manual' | 'schedule'

export interface AssistantTaskTimelineEntry {
  readonly at: number
  readonly elapsedSec: number
  readonly text: string
  readonly state: 'done' | 'running' | 'failed'
}

export interface AssistantTaskView {
  readonly id: string
  readonly sourceSessionId: string
  readonly sourceSessionTitle: string
  readonly title: string
  readonly goal: string
  readonly source: AssistantTaskSource
  readonly scheduleId: string | null
  readonly episodeId: string | null
  readonly originDeviceId: string | null
  readonly originChannel: string | null
  readonly status: AssistantTaskStatus
  readonly step: number
  readonly maxSteps: number
  readonly currentStepText: string
  readonly coarsePhase: string
  readonly modelLabel: string
  readonly summary: string
  readonly bullets: readonly string[]
  readonly fullReport: string
  readonly files: readonly SessionFileView[]
  readonly timeline: readonly AssistantTaskTimelineEntry[]
  readonly errorFriendly: string | null
  readonly errorTech: string | null
  readonly sourceTurn: number | null
  readonly startedAt: number | null
  readonly completedAt: number | null
  readonly readAt: number | null
  readonly attempt: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly noticePending?: boolean
}

export interface AssistantTasksListResponse {
  readonly available: boolean
  readonly now: number
  readonly items: readonly AssistantTaskView[]
}

export interface AssistantTaskNoticePayload {
  readonly kind: 'dispatched' | 'result'
  readonly taskId: string
  readonly source?: AssistantTaskSource
  readonly scheduleId?: string | null
  readonly originDeviceId?: string | null
  readonly originChannel?: string | null
  readonly title: string
  readonly goal?: string
  readonly turn: number | null
  readonly createdAt: number
  readonly status?: 'done' | 'failed'
  readonly summary?: string
  readonly bullets?: readonly string[]
  readonly files?: readonly SessionFileView[]
  readonly step?: number
  readonly maxSteps?: number
  readonly elapsedMs?: number
  readonly completedAt?: number
  readonly errorFriendly?: string | null
  readonly errorTech?: string | null
}

/** 人话耗时：不满一分钟按秒，超过按「X 分 Y 秒」。 */
export function formatTaskDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000))
  const min = Math.floor(totalSec / 60)
  const sec = totalSec % 60
  if (min <= 0) return `${totalSec} 秒`
  return sec === 0 ? `${min} 分钟` : `${min} 分 ${sec} 秒`
}

function clipText(raw: unknown, max: number): string {
  const clean = typeof raw === 'string' ? raw.replace(/[\u0000-\u001f\u007f]+/gu, ' ').replace(/\s+/gu, ' ').trim() : ''
  if (clean.length === 0) return ''
  return clean.length > max ? `${clean.slice(0, max)}…` : clean
}

/** 晓灵步骤 2（C6）：给前台对话看的人话概括阶段，绝不暴露步数、工具名或底层检索词。 */
export function coarsePhaseLabel(toolName: string | null, status: AssistantTaskStatus): string {
  if (status === 'done') return '已完成'
  if (status === 'failed') return '未完成'
  if (status === 'cancelled') return '已取消'
  if (status === 'waiting_approval') return '等待你确认'
  if (status === 'queued') return '准备开始'
  switch (toolName) {
    case 'web_search':
    case 'web_fetch':
      return '正在查资料与核实'
    case 'read_attachment':
      return '正在核对文件资料'
    case 'search_memory':
      return '正在结合过往记录整理'
    case 'create_file':
      return '正在整理生成文件'
    case 'drive_read':
    case 'drive_list':
      return '正在查阅网盘资料'
    case 'drive_save':
    case 'drive_move':
    case 'drive_trash':
      return '正在准备网盘确认卡'
    case 'load_skill':
    case 'mail_list_accounts':
    case 'mail_search':
    case 'mail_read':
      return '正在查看与核对邮件'
    case 'mail_propose_send':
    case 'mail_propose_cleanup':
      return '正在准备确认卡片'
    default:
      return '正在查资料与整理'
  }
}

/** 确定性翻译后台工具调用为一步人话进度描述（不泄漏敏感凭据）。 */
export function friendlyToolProgressText(toolName: string, args: Record<string, unknown> | null): string {
  switch (toolName) {
    case 'web_search': {
      const q = clipText(args?.query, 28)
      return q.length > 0 ? `正在搜索「${q}」…` : '正在检索最新网上资料…'
    }
    case 'web_fetch':
      return '正在细读参考网页正文…'
    case 'read_attachment':
      return '正在查阅上传的文档附件…'
    case 'search_memory':
      return '正在查阅相关个人记忆…'
    case 'create_file': {
      const name = clipText(args?.filename, 28)
      return name.length > 0 ? `正在生成文件《${name}》…` : '正在整理并生成文件…'
    }
    case 'drive_read':
    case 'drive_list':
      return '正在查阅网盘资料'
    case 'drive_save':
    case 'drive_move':
    case 'drive_trash':
      return '正在准备网盘确认卡'
    case 'load_skill':
      return '正在核对处理规矩…'
    case 'mail_list_accounts':
      return '正在核对已连接的邮箱…'
    case 'mail_search':
      return '正在检索邮箱相关邮件…'
    case 'mail_read':
      return '正在阅读相关邮件正文…'
    case 'mail_propose_send':
      return '正在起草邮件并生成确认卡…'
    case 'mail_propose_cleanup':
      return '正在筛选推广邮件并生成清理确认卡…'
    default:
      return '正在整理分析资料…'
  }
}

export interface ParsedBackgroundTaskReport {
  readonly summary: string
  readonly bullets: string[]
  readonly fullReport: string
}

function cleanBulletLine(raw: string): string {
  return raw
    .replace(/^[-*•]\s+/u, '')
    .replace(/^\d+[.)、]\s+/u, '')
    .replace(/\*\*([^*]+)\*\*/gu, '$1')
    .replace(/`([^`]+)`/gu, '$1')
    .replace(/\s+/gu, ' ')
    .trim()
}

function clipSentence(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/**
 * 确定性提取报告结构：
 * - 优先解析「## 核心结论 / 总结 / 要点」下的列表项；
 * - 次选全文前 4 条列表项或前几句实质正文；
 * - `summary` 取第一条要点或首段摘要（≤180 字），供顶部通知条与列表副标题展示。
 */
export function parseBackgroundTaskReport(rawText: string): ParsedBackgroundTaskReport {
  const fullReport = String(rawText ?? '').replace(/\r\n/gu, '\n').trim()
  if (fullReport.length === 0) {
    return { summary: '', bullets: [], fullReport: '' }
  }
  const lines = fullReport.split('\n')
  const sectionBullets: string[] = []
  let inKeySection = false

  for (const line of lines) {
    const trimmed = line.trim()
    if (/^#{1,4}\s*(?:核心结论|结论要点|要点总结|总结|核心发现|关键结论)/u.test(trimmed)) {
      inKeySection = true
      continue
    }
    if (inKeySection && /^#{1,4}\s+/u.test(trimmed)) {
      break
    }
    if (inKeySection && /^(?:[-*•]|\d+[.)、])\s+/u.test(trimmed)) {
      const cleaned = cleanBulletLine(trimmed)
      if (cleaned.length > 0) sectionBullets.push(clipSentence(cleaned, 140))
      if (sectionBullets.length >= 4) break
    }
  }

  let bullets = sectionBullets
  if (bullets.length === 0) {
    const fallbackBullets: string[] = []
    for (const line of lines) {
      const trimmed = line.trim()
      if (/^(?:[-*•]|\d+[.)、])\s+/u.test(trimmed)) {
        const cleaned = cleanBulletLine(trimmed)
        if (cleaned.length >= 4) fallbackBullets.push(clipSentence(cleaned, 140))
        if (fallbackBullets.length >= 4) break
      }
    }
    bullets = fallbackBullets
  }

  const firstParagraph = fullReport
    .split(/\n{2,}/u)
    .map((block) => block.replace(/^#{1,6}\s+.*$/gmu, '').replace(/\s+/gu, ' ').trim())
    .find((block) => block.length > 0) ?? ''

  const summarySource = bullets[0] ?? cleanBulletLine(firstParagraph) ?? fullReport.replace(/\s+/gu, ' ').trim()
  const summary = clipSentence(summarySource, 180)
  return { summary, bullets, fullReport }
}
