import { appendPluginRecord, type Session } from '@deepseek-ai/dsh-session'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import {
  SESSION_FILE_FORMATS,
  SESSION_FILE_NOTICE_RECORD_TYPE,
  type SessionFileNoticePayload,
  type SessionFileView,
} from './contract.ts'

declare module '@deepseek-ai/dsh-session' {
  interface PluginRecordMap {
    'plugin:personal/session-file': SessionFileNoticePayload
  }
}

/** 生成文件工具端口（生产 = SessionFilesService）。 */
export interface SessionFileToolPort {
  saveGenerated?: import('./service.ts').SessionFilesService['saveGenerated']
  executeTool(
    name: string,
    args: Record<string, unknown>,
    context: { sessionId: string },
  ): Promise<{ text: string; file?: SessionFileView }>
}

export interface SessionFileToolOptions {
  getPort: () => SessionFileToolPort | undefined
  now: () => number
  /** 后台长任务 worker 模式：把生成的文件归属到原对话，并跳过当前临时会话轻事件，交由 onFileCreated 登记。 */
  targetSessionId?: string
  onFileCreated?: (file: SessionFileView) => void
}

interface SessionEventLike {
  type: string
  data?: unknown
}

/** 当前轮次（最后一个 `turn/start` 的 turn）；卡片按它挂到该轮助手回复下。 */
export function currentTurnOfEvents(events: readonly SessionEventLike[]): number | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!
    if (event.type !== 'turn/start') continue
    const turn = Number((event.data as { turn?: unknown } | null)?.turn)
    return Number.isFinite(turn) ? turn : null
  }
  return null
}

export const SESSION_FILE_TOOL_DESCRIPTION
  = '用户要 Excel / 表格、Word / 文档、CSV 或网页这类可预览可下载的文件时，直接用它生成（不要用 run_command 写脚本代替）。'
  + '用户说「整理成 Excel / 表格」「写成 Word / 文档」「导出 CSV」「做个网页」都算。'
  + 'xlsx / csv 用 sheets 传结构化表格；docx / md 用 content 传 Markdown（标题、列表、表格、**加粗**）；html 用 content 传完整网页源码。'
  + '用户要改已生成的文件时，传 revisesFileId 生成新版本（同格式，旧版本保留）。'

export function createSessionFileTool(options: SessionFileToolOptions): ToolDefinition {
  return defineTool({
    name: 'create_file',
    description: SESSION_FILE_TOOL_DESCRIPTION,
    parameters: {
      format: { type: 'string', required: true, enum: [...SESSION_FILE_FORMATS], description: 'xlsx=Excel / docx=Word / md=Markdown / csv / html=网页' },
      filename: { type: 'string', required: true, description: '文件名（不用带扩展名），如「本周开销」' },
      content: { type: 'string', description: 'docx / md：Markdown 正文；html：网页源码；csv 也可直接给 CSV 文本' },
      sheets: {
        type: 'array',
        description: 'xlsx / csv：工作表列表（csv 只用第一个）',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', required: true, description: '工作表名（≤31 字）' },
            columns: { type: 'array', required: true, items: { type: 'string' }, description: '表头' },
            rows: {
              type: 'array',
              required: true,
              description: '数据行，每行与表头同序；数字直接写数字',
              items: { type: 'array', items: { type: 'json', description: '单元格：文字、数字、true/false 或 null' } },
            },
          },
        },
      },
      revisesFileId: { type: 'string', description: '修改已生成文件时填它的文件 id（之前工具结果里的 id），生成同组新版本' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', required: true },
        },
      },
      render: (_args, value) => {
        const text = typeof (value as { text?: unknown } | null)?.text === 'string' ? (value as { text: string }).text : ''
        return [{ type: 'text', text }]
      },
    },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      const port = options.getPort()
      if (port === undefined) return { text: '生成文件功能当前不可用。' }
      const agent = exec.agent
      if (agent === undefined) return { text: '没有成功：拿不到当前对话，无法生成文件。' }
      const targetSid = options.targetSessionId ?? String(agent.id)
      const result = await port.executeTool('create_file', args as Record<string, unknown>, { sessionId: targetSid })
      if (result.file !== undefined) {
        options.onFileCreated?.(result.file)
        if (options.targetSessionId === undefined) {
          try {
            const session = agent.session as Session
            appendPluginRecord(session, SESSION_FILE_NOTICE_RECORD_TYPE, {
              turn: currentTurnOfEvents(session.ownEvents() as readonly SessionEventLike[]),
              file: result.file,
              createdAt: options.now(),
            })
          } catch {
            // 轻反馈写失败不影响已生成的文件（顶栏文件列表 / 任务页仍可见）
          }
        }
      }
      return { text: result.text }
    },
  })
}
