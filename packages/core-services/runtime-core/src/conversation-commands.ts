/**
 * 第三阶段 D7 · `conversation-commands` Bundle：旁问 / 纯对话撤销重做 / 外部编辑器。
 *
 * 设计口径（D7 任务卡 §5）：
 * - **旁问是独立只读辅助请求**：提交时取当前 Session 的不可变消息快照，直接走
 *   `ctx.llm.stream`（不挂工具、不占 AgentLoop 执行纤维），**不写** Session / Task / Turn /
 *   Run / claim；用量只写既有 `usage_ledger`（`task_id=NULL`、`session_id`、`extras.source='BTW'`）。
 * - **undo / redo 只追加对话回退边界，不物理删历史**：undo 用 dsh surface 的
 *   `surfaceOp: replace`（与 clear 同一条官方机制）把目标轮从**模型投影**中移除，并写
 *   `plugin:personal/conversation-undo` 记录 prompt / 被替换 seq；redo 在未发送新输入前，
 *   用新的 append 节点重建原消息（首条以 replace 吃掉 undo 边界），再写
 *   `plugin:personal/conversation-redo` 供网页隐藏模型副本、避免重复气泡。
 * - **编辑器只交换草稿**：REPL / 桌面受控通道才注册 `promptEditor`；Web 组合
 *   `promptEditor:false` 时明确拒绝且零进程。临时目录 0700、文件 0600、退出清理；
 *   取消 / 未修改 / 失败都不改原草稿。
 *
 * 复用评估（AGENTS §0.1）：
 * - 上下文投影：复用 dsh `Session.deriveMessages()` 与 `surfaceOp: replace`，不复制 surface 实现；
 * - 用量：复用 TaskDomain 的 `usage.record`（纯聊天 `task_id=NULL` 的既有路径），
 *   不新建计量表 / 第二计量源；
 * - 模型通道：复用 `ctx.llm.stream` 与既有 Provider 配置，不新增 Adapter；
 * - 编辑器：复用 `$VISUAL` / `$EDITOR` 与 node 子进程，不引入编辑器依赖。
 *
 * 范围纪律：本文件是新增 Bundle；不修改 `task-runtime.ts`，不接管任务 / Run / 授权。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  appendPluginRecord,
  SessionId,
  SessionSeq,
  type Session,
  type SessionEvent,
} from '@deepseek-ai/dsh-session'
import {
  BlockAssembler,
  createAssistantMessage,
  createUserMessage,
  type TokenUsage,
} from '@deepseek-ai/dsh-llm'
import {
  asGuardrailConfig,
  estimateCost,
  evaluateGlobalBudget,
  validateGuardrailConfig,
  type UsageSumByModel,
} from '@personal/guardrails'
import {
  insertUsageLedgerRecord,
  latestGuardrailConfigRecord,
  sumUsageByModelRecords,
  type EngineStore,
  type UsageModelTotalsRecord,
} from '@personal/persistence'
import type {
  SessionRedoResponse,
  SessionSideQuestionResponse,
  SessionSideQuestionUsageView,
  SessionUndoResponse,
} from '@personal/event-bus/session-inbox-contract'

export const name = 'conversation-commands'

/**
 * 必需服务（缺任一 = Cordis fail loud，不静默降级）：
 * - `sessions` / `agents`：定位当前 live Session 与串行执行 `runMaintenance`；
 * - `llm`：旁问的独立模型请求；
 * - `commands`：把 /btw /undo /redo /editor 注册进**同一个**命令表；
 * - `sessionPersistence`：使用量走既有 `usage_ledger`、撤销前检查 claim；
 * - `sessionInbox`：撤销前确认没有 pending 输入（避免撤销后旧输入立刻重发）。
 */
export const inject = ['sessions', 'agents', 'llm', 'commands', 'sessionPersistence', 'sessionInbox']

/** 组合配置（只有 chat / 桌面受控通道可打开 promptEditor）。 */
export interface ConversationCommandsConfig {
  /** Web 组合必须为 false：拉起本机 OS 编辑器是独立安全 APPROVAL。 */
  promptEditor?: boolean
  /** 编辑器无操作超时；到点 kill（默认 30 分钟，只影响本机编辑器进程）。 */
  editorTimeoutMs?: number
  /** 旁问请求超时（默认 120 秒；到点 abort，不写半截账）。 */
  sideQuestionTimeoutMs?: number
  /** 旁问单次输出 token 上限（默认 4096；再被 `single_request_output_max_tokens` 收紧）。 */
  sideQuestionMaxTokens?: number
}

export interface PromptEditorOutcome {
  ok: boolean
  /** 成功时编辑器返回的正文（不自动执行）。 */
  text?: string
  code?: string
  message?: string
}

export interface ConversationCommandsService {
  sideQuestion(input: { sessionId: string; question: string }): Promise<SessionSideQuestionResponse>
  undo(input: { sessionId: string }): Promise<SessionUndoResponse>
  redo(input: { sessionId: string }): Promise<SessionRedoResponse>
  /** REPL 专用；Web 组合 `promptEditor:false` 时返回 unavailable。 */
  editPrompt(input: { draft?: string }): Promise<PromptEditorOutcome>
  dispose(): Promise<void>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    conversationCommands: ConversationCommandsService
  }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** undo 边界节点：模型可见的一段系统事实，不是用户亲口发言。 */
    'conversation-undo': {
      kind: 'conversation-undo'
      form: 'notice'
      summary: string
    }
    /** redo 重建的用户消息副本（网页据此隐藏，避免与历史原文重复显示）。 */
    'conversation-redo-copy': {
      kind: 'conversation-redo-copy'
      form: 'notice'
      summary: string
    }
  }
}

declare module '@deepseek-ai/dsh-session' {
  interface PluginRecordMap {
    /** 一次 undo 的持久审计事实（模型不可见；redo 的反向依据）。 */
    'plugin:personal/conversation-undo': {
      targetSeq: number
      markerSeq: number
      shadowedSeqs: number[]
      prompt: string
      createdAt: number
      idempotencyKey: string
    }
    /** 一次 redo 的持久审计事实；网页用 restoredCopySeqs 隐藏模型副本。 */
    'plugin:personal/conversation-redo': {
      undoRecordSeq: number
      restoredCopySeqs: number[]
      createdAt: number
    }
  }
}

const UNDO_KIND = 'conversation-undo'
const REDO_COPY_KIND = 'conversation-redo-copy'
const UNDO_RECORD_TYPE = 'plugin:personal/conversation-undo'
const REDO_RECORD_TYPE = 'plugin:personal/conversation-redo'

const UNDO_BOUNDARY_TEXT =
  '[对话回退] 用户撤销了最近一轮纯对话；这些消息仍保存在会话日志中，但已从当前模型上下文中移除。'
  + ' The user reverted the latest pure-chat exchange; the original messages remain in the session log'
  + ' but are excluded from the current model context.'

const UNDO_PENDING_MESSAGE = '上一次撤销还在生效：先发送新输入或执行 /redo，不能连续撤销。'
const UNDO_TOOLS_MESSAGE = '最近一轮包含工具调用 / 真实副作用：为安全起见不能撤销，也不会删除真实结果。请到任务页查看结果，或手动继续对话。'
const UNDO_BUSY_MESSAGE = '当前有一轮正在执行：先等它结束（或停止这一轮）再撤销。'
const UNDO_EMPTY_MESSAGE = '没有可撤销的用户输入：当前上下文里还没有纯对话轮次。'
const UNDO_UNSUPPORTED_MESSAGE = '最近一条不是用户直接输入（例如定时触发 / 系统记录）：不能把它放回输入器。'
const REDO_NONE_MESSAGE = '没有可重做的撤销：先执行 /undo。'
const REDO_EXPIRED_MESSAGE = '这次撤销已经失效（上下文被清空 / 压缩，或已有新的输入）：不能重做。'
const REDO_SUPERSEDED_MESSAGE = '撤销后又发送了新输入：这次撤销不能再重做。'

/** 当前 Model 路由：优先会话 request header，其次入口默认模型。 */
interface ModelSelectionView {
  provider: string
  model: string
}

interface DefaultModelSeam {
  currentSelection?: () => ModelSelectionView
}

interface SessionInboxSeam {
  list(input: { sessionId: string; limit?: number; pendingOnly?: boolean }): {
    pending: ReadonlyArray<{ inputId: string }>
  }
}

interface UndoRecordView {
  seq: number
  targetSeq: number
  markerSeq: number
  shadowedSeqs: number[]
  prompt: string
  createdAt: number
}

class ConversationCommands implements ConversationCommandsService {
  private readonly ctx: Context
  private readonly config: ConversationCommandsConfig
  private readonly promptEditor: PromptEditor
  private readonly sideQuestions = new Map<string, AbortController>()
  private disposed = false

  constructor(ctx: Context, config: ConversationCommandsConfig) {
    this.ctx = ctx
    this.config = config
    this.promptEditor = new PromptEditor({
      enabled: config.promptEditor === true,
      ...(config.editorTimeoutMs === undefined ? {} : { timeoutMs: config.editorTimeoutMs }),
    })
  }

  async sideQuestion(input: { sessionId: string; question: string }): Promise<SessionSideQuestionResponse> {
    if (this.disposed) return failure('disposed', 'conversation-commands 已卸载：旁问没有发出')
    const question = input.question.trim()
    if (question.length === 0) return failure('btw-empty', '旁问需要一个非空问题。')
    if (Array.from(question).length > 8_000) return failure('btw-too-long', '旁问问题太长（最多 8,000 字）。')
    const agent = this.agentOf(input.sessionId)
    if (agent === undefined) return failure('session-not-live', '当前会话未在本进程加载：先打开该会话再旁问。')
    if (this.sideQuestions.has(input.sessionId)) {
      return failure('btw-busy', '已有旁问在进行：等它完成再问，主对话不受影响。')
    }
    const budget = this.budgetBlock()
    if (budget !== null) return failure('btw-budget', budget)

    const target = this.modelOf(agent.session)
    if (target === undefined) return failure('btw-no-model', '当前会话还没有可用模型：先完成一轮对话或配置默认模型。')
    const maxTokens = this.sideQuestionMaxTokens()

    const aborter = new AbortController()
    const timeoutMs = this.config.sideQuestionTimeoutMs ?? 120_000
    const timer = setTimeout(() => aborter.abort(new Error('side question timeout')), timeoutMs)
    timer.unref?.()
    this.sideQuestions.set(input.sessionId, aborter)
    const requestId = `btw-${randomUUID()}`
    try {
      // 快照是提交时刻的不可变消息数组：旁问后续不读 Session，也不回写 Session。
      const messages = [...agent.session.deriveMessages(), createUserMessage({
        content: [{ type: 'text', text: question }],
        source: { kind: 'user' },
      })]
      const assembler = new BlockAssembler()
      for await (const chunk of this.ctx.llm.stream({
        provider: target.provider,
        model: target.model,
        messages,
        maxTokens,
        sessionId: SessionId(input.sessionId),
        signal: aborter.signal,
      })) {
        assembler.push(chunk)
      }
      const finish = assembler.finish
      if (finish.kind !== 'stop') {
        const detail = finish.kind === 'error' || finish.kind === 'aborted' ? finish.failure?.message : undefined
        return failure(
          finish.kind === 'aborted' ? 'btw-cancelled' : 'btw-failed',
          finish.kind === 'max-tokens'
            ? '旁问回答达到输出上限被截断：可以缩短问题或稍后重试。'
            : `旁问失败：${detail ?? `模型流以 ${finish.kind} 结束`}`,
        )
      }
      const answer = assembler.blocks()
        .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
        .map((block) => block.text)
        .join('\n')
        .trim()
      if (answer.length === 0) return failure('btw-empty-answer', '模型没有返回正文：换一种问法再试。')
      const usage = assembler.usage ?? undefined
      const usageRecorded = this.recordBtwUsage({
        sessionId: input.sessionId,
        provider: target.provider,
        model: target.model,
        usage,
        requestId,
      })
      return {
        ok: true,
        requestId,
        answer,
        providerId: target.provider,
        modelId: target.model,
        usage: usageViewOf(usage),
        usageRecorded,
        ...(usageRecorded ? {} : { message: '回答已生成，但用量没有写进账本：请查看服务端日志。' }),
      }
    } catch (error) {
      const aborted = aborter.signal.aborted
      return failure(
        aborted ? 'btw-cancelled' : 'btw-failed',
        `旁问失败：${error instanceof Error ? error.message : String(error)}`,
      )
    } finally {
      clearTimeout(timer)
      this.sideQuestions.delete(input.sessionId)
    }
  }

  async undo(input: { sessionId: string }): Promise<SessionUndoResponse> {
    if (this.disposed) return undoFailure('disposed', 'conversation-commands 已卸载。')
    const agent = this.agentOf(input.sessionId)
    if (agent === undefined) return undoFailure('session-not-live', '当前会话未在本进程加载：先打开该会话再撤销。')
    try {
      await waitBrieflyIdle(agent)
      return await agent.runMaintenance(async (signal) => {
        signal.throwIfAborted()
        return this.performUndo(agent, input.sessionId)
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (/already has active work|active/i.test(message)) return undoFailure('conversation-busy', UNDO_BUSY_MESSAGE)
      return undoFailure('undo-failed', `撤销没有完成：${message}`)
    }
  }

  async redo(input: { sessionId: string }): Promise<SessionRedoResponse> {
    if (this.disposed) return redoFailure('disposed', 'conversation-commands 已卸载。')
    const agent = this.agentOf(input.sessionId)
    if (agent === undefined) return redoFailure('session-not-live', '当前会话未在本进程加载：先打开该会话再重做。')
    try {
      await waitBrieflyIdle(agent)
      return await agent.runMaintenance(async (signal) => {
        signal.throwIfAborted()
        return this.performRedo(agent)
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (/already has active work|active/i.test(message)) return redoFailure('conversation-busy', '当前有一轮正在执行：先等它结束再重做。')
      return redoFailure('redo-failed', `重做没有完成：${message}`)
    }
  }

  editPrompt(input: { draft?: string }): Promise<PromptEditorOutcome> {
    if (this.disposed) return Promise.resolve({ ok: false, code: 'disposed', message: 'conversation-commands 已卸载。' })
    return this.promptEditor.edit(input.draft ?? '')
  }

  async dispose(): Promise<void> {
    this.disposed = true
    for (const aborter of this.sideQuestions.values()) aborter.abort(new Error('conversation-commands disposed'))
    this.sideQuestions.clear()
    await this.promptEditor.dispose()
  }

  // ───────────────────────── undo / redo 执行 ─────────────────────────

  private performUndo(agent: Agent, sessionId: string): SessionUndoResponse {
    const session = agent.session
    const store = this.store()
    if (this.hasPendingInput(sessionId)) {
      return undoFailure('undo-pending-input', '输入队列里还有待发送消息：先等它送达或取消，再撤销。')
    }
    const risky = riskyTaskFacts(store, sessionId)
    if (risky !== null) return undoFailure(risky.code, risky.message)

    const view = surfaceViewOf(session)
    // 上一次撤销还停在 surface 尾部：连续 undo 明确拒绝（不覆盖输入框里已返回的 prompt）。
    const lastNodeEvent = view.bySeq.get(view.nodes[view.nodes.length - 1] ?? -1)
    if (lastNodeEvent !== undefined && isUndoMarker(lastNodeEvent)) {
      return undoFailure('undo-pending', UNDO_PENDING_MESSAGE)
    }
    const floorIndex = lastHistoryBoundaryIndex(view)
    const floorSeq = floorIndex < 0 ? -1 : view.nodes[floorIndex]!
    const active = activeTurnOf(view.events, floorSeq)
    if (active) return undoFailure('conversation-busy', UNDO_BUSY_MESSAGE)

    // 工具轮 / 副作用：从最近 checkpoint 之后任何 tool/call 或 tool/result 都拒绝。
    for (const event of view.events) {
      if (Number(event.seq) <= floorSeq) continue
      if (event.type === 'tool/call' || event.type === 'tool/result') {
        return undoFailure('conversation-has-tools', UNDO_TOOLS_MESSAGE)
      }
    }

    const latestUserIndex = lastUserIndexAfter(view, floorIndex)
    if (latestUserIndex < 0) return undoFailure('undo-empty', UNDO_EMPTY_MESSAGE)
    const latestUserEvent = view.bySeq.get(view.nodes[latestUserIndex]!)
    if (latestUserEvent === undefined || latestUserEvent.type !== 'user/message') {
      return undoFailure('undo-empty', UNDO_EMPTY_MESSAGE)
    }
    if (isUndoMarker(latestUserEvent)) return undoFailure('undo-pending', UNDO_PENDING_MESSAGE)
    if (!isDirectUserMessage(latestUserEvent)) return undoFailure('undo-unsupported', UNDO_UNSUPPORTED_MESSAGE)

    // 目标之后只允许「用户直接输入 / 助手正文」；系统记录或定时触发不能一起被影子化。
    for (let index = latestUserIndex + 1; index < view.nodes.length; index += 1) {
      const event = view.bySeq.get(view.nodes[index]!)
      if (event === undefined) continue
      if (event.type === 'assistant/message') continue
      if (event.type === 'user/message' && isDirectUserMessage(event)) continue
      return undoFailure('undo-unsupported', '目标之后还有系统记录 / 定时触发：为安全起见不能整段撤销。')
    }

    const targetSeq = Number(latestUserEvent.seq)
    const endSeq = view.nodes[view.nodes.length - 1]!
    const shadowedSeqs = view.nodes
      .slice(latestUserIndex)
      .filter((seq) => seq >= targetSeq && seq <= endSeq)
      .map((seq) => Number(seq))
    if (shadowedSeqs.length === 0) return undoFailure('undo-empty', UNDO_EMPTY_MESSAGE)
    const recovered = promptOf(latestUserEvent)
    const prompt = recovered.text
    const marker = createUserMessage({
      content: [{ type: 'text', text: UNDO_BOUNDARY_TEXT }],
      source: { kind: UNDO_KIND, form: 'notice', summary: 'Latest pure-chat exchange reverted by the user' },
    })
    const appended = session.append('user/message', marker, {
      surfaceOp: { op: 'replace', startSeq: SessionSeq(targetSeq), endSeq: SessionSeq(endSeq) },
      sourceEventSeqs: shadowedSeqs.map((seq) => SessionSeq(seq)),
    })
    appendPluginRecord(session, UNDO_RECORD_TYPE, {
      targetSeq,
      markerSeq: Number(appended.seq),
      shadowedSeqs,
      prompt,
      createdAt: Date.now(),
      idempotencyKey: randomUUID(),
    })
    return {
      ok: true,
      prompt,
      ...(recovered.note === undefined ? {} : { promptNote: recovered.note }),
      targetSeq,
      markerSeq: Number(appended.seq),
      removedCount: shadowedSeqs.length,
      message: `已撤销最近一轮纯对话（${String(shadowedSeqs.length)} 条消息）；原输入已回到输入框，历史仍保留。`,
    }
  }

  private performRedo(agent: Agent): SessionRedoResponse {
    const session = agent.session
    const record = latestUndoRecord(session)
    if (record === null) return redoFailure('redo-none', REDO_NONE_MESSAGE)
    const view = surfaceViewOf(session)
    const markerIndex = view.nodes.indexOf(record.markerSeq)
    if (markerIndex < 0) return redoFailure('redo-expired', REDO_EXPIRED_MESSAGE)
    if (markerIndex !== view.nodes.length - 1) return redoFailure('redo-superseded', REDO_SUPERSEDED_MESSAGE)
    if (record.shadowedSeqs.length === 0) return redoFailure('redo-none', REDO_NONE_MESSAGE)

    const restored: number[] = []
    let replaceMarker = true
    try {
      for (const seq of record.shadowedSeqs) {
        const event = view.bySeq.get(seq)
        if (event === undefined) return redoFailure('redo-expired', REDO_EXPIRED_MESSAGE)
        if (event.type === 'assistant/message') {
          const original = event.data.message
          const copy = createAssistantMessage({
            content: original.content,
            source: {
              provider: original.source.provider,
              model: original.source.model,
              ...(original.source.replayState === undefined ? {} : { replayState: original.source.replayState }),
            },
          })
          const appended = session.append('assistant/message', { ...event.data, message: copy }, { surfaceOp: 'append' })
          restored.push(Number(appended.seq))
          replaceMarker = false
          continue
        }
        if (event.type === 'user/message') {
          const copy = createUserMessage({
            content: event.data.content,
            source: { kind: REDO_COPY_KIND, form: 'notice', summary: 'Restored by /redo' },
          })
          const appended = replaceMarker
            ? session.append('user/message', copy, {
                surfaceOp: {
                  op: 'replace',
                  startSeq: SessionSeq(record.markerSeq),
                  endSeq: SessionSeq(record.markerSeq),
                },
                sourceEventSeqs: [SessionSeq(record.markerSeq), SessionSeq(seq)],
              })
            : session.append('user/message', copy, {
                surfaceOp: 'append',
                sourceEventSeqs: [SessionSeq(seq)],
              })
          restored.push(Number(appended.seq))
          replaceMarker = false
          continue
        }
        return redoFailure('redo-unsupported', '被撤销的范围里出现了不支持恢复的事件类型：不伪造重做。')
      }
    } catch (error) {
      return redoFailure('redo-failed', `重做没有完成：${error instanceof Error ? error.message : String(error)}`)
    }
    appendPluginRecord(session, REDO_RECORD_TYPE, {
      undoRecordSeq: record.seq,
      restoredCopySeqs: restored,
      createdAt: Date.now(),
    })
    return {
      ok: true,
      restoredCount: restored.length,
      message: `已恢复刚撤销的纯对话（${String(restored.length)} 条消息）；输入框里的草稿不再重复发送。`,
    }
  }

  // ───────────────────────── 读面 ─────────────────────────

  private agentOf(sessionId: string): Agent | undefined {
    const agents = (this.ctx as unknown as { agents?: { get?: (id: SessionId) => Agent | undefined } }).agents
    return agents?.get?.(SessionId(sessionId))
  }

  private modelOf(session: Session): ModelSelectionView | undefined {
    const header = session.requestHeader()
    const routed = header?.config
    if (routed !== undefined && routed.provider.length > 0 && routed.model.length > 0) {
      return { provider: routed.provider, model: routed.model }
    }
    const defaultModel = (this.ctx as unknown as { get?: (name: string) => unknown }).get?.('agentDefaultModel') as DefaultModelSeam | undefined
    const selection = defaultModel?.currentSelection?.()
    if (selection !== undefined && selection.provider.length > 0 && selection.model.length > 0) return selection
    return undefined
  }

  private sideQuestionMaxTokens(): number {
    const configured = this.config.sideQuestionMaxTokens ?? 4_096
    const store = this.store()
    if (store === undefined) return configured
    const latest = latestGuardrailConfigRecord(store)
    if (latest === undefined) return configured
    try {
      const config = asGuardrailConfig(latest.content)
      return Math.max(1, Math.min(configured, config.thresholds.single_request_output_max_tokens))
    } catch {
      return configured
    }
  }

  /** 全局预算门：只读既有护栏配置与账本，不写 circuit（旁问不是任务）。 */
  private budgetBlock(): string | null {
    const store = this.store()
    if (store === undefined) return null
    const latest = latestGuardrailConfigRecord(store)
    if (latest === undefined) return null
    const errors = validateGuardrailConfig(latest.content)
    if (errors.length > 0) return `护栏配置 v${String(latest.version)} 不合法（${String(errors.length)} 处）：暂不发起旁问。`
    const config = asGuardrailConfig(latest.content)
    const tokensByModel = sumUsageByModelRecords(store).map(toUsageSumByModel)
    const cost = estimateCost(tokensByModel, config.prices)
    const verdict = evaluateGlobalBudget({
      tokensByModel,
      costUsd: cost.usd,
      costCoverage: cost.coverage,
      inFlightTokens: 0,
      config,
    })
    if (!verdict.exceeded) return null
    return `全局预算已到线，暂停旁问：${verdict.reasons.map((reason) => reason.message).join('；')}`
  }

  /**
   * 旁问用量：写既有 `usage_ledger` 的**同一张追加式表**（task_id=NULL、session_id、
   * extras.source='BTW'），不建第二计量源。
   *
   * 为什么不走 `usage.record` 领域命令：该命令要求 `turn_id` 或 `tool_call_id` 至少一个；
   * 而旁问按任务卡**禁止写 Turn / ToolCall**（不占执行纤维、不写对话历史）。因此这里直接复用
   * 持久化层唯一的 append-only 写函数，与领域命令落的是同一张表 / 同一组字段。
   */
  private recordBtwUsage(input: {
    sessionId: string
    provider: string
    model: string
    usage: TokenUsage | undefined
    requestId: string
  }): boolean {
    const store = this.store()
    if (store === undefined) return false
    try {
      insertUsageLedgerRecord(store, {
        taskId: null,
        sessionId: input.sessionId,
        runId: null,
        turnId: null,
        toolCallId: null,
        providerId: input.provider,
        modelId: input.model,
        inputTokens: input.usage?.inputTokens ?? 0,
        outputTokens: input.usage?.outputTokens ?? 0,
        cachedTokens: input.usage?.cacheReadTokens ?? 0,
        reasoningTokens: input.usage?.reasoningTokens ?? 0,
        extras: { source: 'BTW', request_id: input.requestId },
        mark: input.usage === undefined ? 'unavailable' : 'exact',
        createdAt: Date.now(),
      })
      return true
    } catch {
      return false
    }
  }

  private hasPendingInput(sessionId: string): boolean {
    const inbox = (this.ctx as unknown as { get?: (name: string) => unknown }).get?.('sessionInbox') as SessionInboxSeam | undefined
    if (inbox === undefined) return false
    try {
      return inbox.list({ sessionId, limit: 20, pendingOnly: true }).pending.length > 0
    } catch {
      return false
    }
  }

  private store(): EngineStore | undefined {
    const persistence = (this.ctx as unknown as { get?: (name: string) => unknown }).get?.('sessionPersistence') as { store?: EngineStore } | undefined
    return persistence?.store
  }
}

/** 独立编辑器进程管理：临时目录 0700 / 文件 0600 / 退出清理 / dispose awaited。 */
class PromptEditor {
  private readonly children = new Set<ChildProcess>()
  private readonly tempDirs = new Set<string>()
  private readonly enabled: boolean
  private readonly timeoutMs: number
  private disposed = false
  private activeEdits = 0

  constructor(options: { enabled: boolean; timeoutMs?: number }) {
    this.enabled = options.enabled
    this.timeoutMs = options.timeoutMs ?? 30 * 60_000
  }

  async edit(draft: string): Promise<PromptEditorOutcome> {
    if (!this.enabled) {
      return {
        ok: false,
        code: 'prompt-editor-unavailable',
        message: '网页 / 当前 Profile 没有外部编辑器权限（拉起本机进程需要独立安全批准）；请在终端 REPL 使用 /editor。',
      }
    }
    if (this.disposed) return { ok: false, code: 'disposed', message: '编辑器服务已卸载。' }
    if (this.activeEdits > 0) {
      return { ok: false, code: 'editor-busy', message: '已有一个编辑器窗口在编辑草稿：先完成或取消它，再开第二个。' }
    }
    this.activeEdits += 1
    let dir: string | undefined
    try {
      dir = await mkdtemp(join(tmpdir(), 'personal-agent-editor-'))
      this.tempDirs.add(dir)
      const file = join(dir, 'draft.md')
      await writeFile(file, draft, { mode: 0o600 })
      await chmod(file, 0o600)
      const command = editorCommand()
      const code = await this.run(command, file)
      if (code !== 0) {
        return { ok: false, code: 'editor-cancelled', message: '已取消：编辑器非正常退出，草稿未改动。' }
      }
      const text = await readFile(file, 'utf8')
      if (this.disposed) return { ok: false, code: 'disposed', message: '编辑器服务在编辑期间被卸载：草稿未回填。' }
      if (text.trim().length === 0) {
        return { ok: false, code: 'editor-cancelled', message: '已取消：编辑器返回空内容，草稿未改动。' }
      }
      if (text === draft) {
        return { ok: false, code: 'editor-unchanged', message: '草稿没有变化（编辑器直接退出）。' }
      }
      return { ok: true, text }
    } catch (error) {
      return {
        ok: false,
        code: 'editor-failed',
        message: `无法打开编辑器：${error instanceof Error ? error.message : String(error)}。草稿未改动。`,
      }
    } finally {
      this.activeEdits = Math.max(0, this.activeEdits - 1)
      if (dir !== undefined) {
        this.tempDirs.delete(dir)
        await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      }
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    const exits = [...this.children].map((child) => new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve()
        return
      }
      const timer = setTimeout(resolve, 2_000)
      timer.unref?.()
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      try {
        child.kill('SIGTERM')
        const kill = setTimeout(() => {
          try {
            child.kill('SIGKILL')
          } catch {
            // 已退出。
          }
        }, 1_000)
        kill.unref?.()
      } catch {
        clearTimeout(timer)
        resolve()
      }
    }))
    await Promise.all(exits)
    this.children.clear()
    await Promise.all([...this.tempDirs].map((dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined)))
    this.tempDirs.clear()
  }

  private run(command: { file: string; args: string[] }, file: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const child = spawn(command.file, [...command.args, file], { stdio: 'inherit' })
      this.children.add(child)
      const timer = setTimeout(() => {
        try {
          child.kill('SIGTERM')
        } catch {
          // 已退出。
        }
        // 不响应 SIGTERM 的编辑器在 2s 后强制结束（超时必须真的生效）。
        const kill = setTimeout(() => {
          try {
            child.kill('SIGKILL')
          } catch {
            // 已退出。
          }
        }, 2_000)
        kill.unref?.()
      }, this.timeoutMs)
      timer.unref?.()
      child.once('error', (error) => {
        clearTimeout(timer)
        this.children.delete(child)
        reject(error)
      })
      child.once('exit', (code) => {
        clearTimeout(timer)
        this.children.delete(child)
        resolve(code ?? 1)
      })
    })
  }
}

function editorCommand(): { file: string; args: string[] } {
  const visual = (process.env.VISUAL ?? '').trim()
  const editor = (process.env.EDITOR ?? '').trim()
  const value = visual.length > 0 ? visual : editor.length > 0 ? editor : 'vi'
  const parts = value.match(/"[^"]*"|'[^']*'|\S+/gu) ?? [value]
  const clean = (part: string): string => part.replace(/^["']|["']$/gu, '')
  const [file, ...args] = parts.map(clean)
  return { file: file ?? 'vi', args: args.filter((part) => part.length > 0) }
}

/**
 * 轮尾窗口（助手正文已落定、TURN_DONE 还没到）不是「活跃执行」：短暂等 idle 再判断。
 * 真正在跑的一轮仍会超时并明确拒绝，不打断、不排队。
 */
async function waitBrieflyIdle(agent: Agent): Promise<void> {
  if (agent.status !== 'running') return
  await Promise.race([
    agent.whenIdle(),
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 800)
      timer.unref?.()
    }),
  ])
}

// ───────────────────────── 纯函数 helper ─────────────────────────

interface SurfaceView {
  nodes: number[]
  events: readonly SessionEvent[]
  bySeq: Map<number, SessionEvent>
}

function surfaceViewOf(session: Session): SurfaceView {
  const events = session.snapshotEvents()
  const bySeq = new Map<number, SessionEvent>()
  for (const event of events) bySeq.set(Number(event.seq), event)
  return { nodes: session.surface.nodes.map(Number), events, bySeq }
}

function sourceKindOf(event: SessionEvent): string | undefined {
  if (event.type !== 'user/message') return undefined
  const source = (event.data as { source?: { kind?: unknown } }).source
  return typeof source?.kind === 'string' ? source.kind : undefined
}

function isUndoMarker(event: SessionEvent): boolean {
  return sourceKindOf(event) === UNDO_KIND
}

function isHistoryBoundary(event: SessionEvent): boolean {
  const kind = sourceKindOf(event)
  return kind === 'session-context-clear' || kind === 'compact-checkpoint' || kind === UNDO_KIND
}

function lastHistoryBoundaryIndex(view: SurfaceView): number {
  for (let index = view.nodes.length - 1; index >= 0; index -= 1) {
    const event = view.bySeq.get(view.nodes[index]!)
    if (event !== undefined && isHistoryBoundary(event)) return index
  }
  return -1
}

function lastUserIndexAfter(view: SurfaceView, floorIndex: number): number {
  for (let index = view.nodes.length - 1; index > floorIndex; index -= 1) {
    const event = view.bySeq.get(view.nodes[index]!)
    if (event?.type === 'user/message') return index
  }
  return -1
}

function isDirectUserMessage(event: SessionEvent): boolean {
  const kind = sourceKindOf(event)
  return kind === 'user' || kind === REDO_COPY_KIND
}

function userTextOf(event: SessionEvent): string {
  if (event.type !== 'user/message') return ''
  const content = (event.data as { content?: unknown }).content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block): block is { type: 'text'; text: string } => (
      typeof block === 'object' && block !== null
      && (block as { type?: unknown }).type === 'text'
      && typeof (block as { text?: unknown }).text === 'string'
    ))
    .map((block) => block.text)
    .join('\n')
    .trim()
}

/**
 * 从**实际落库的模型消息**恢复用户可见的输入：
 * - Shell 模式落的是 run_command 指令（D6），恢复为 `!命令`；
 * - `@` 引用 / 文本附件落的是展开后的文件正文（D6），只保留用户写的部分，并如实提示未回填。
 */
function promptOf(event: SessionEvent): { text: string; note?: string } {
  const raw = userTextOf(event)
  if (raw.length === 0) return { text: '' }
  if (raw.startsWith('[Shell 模式]')) {
    const match = /命令（原样执行）：([^\n]*)/u.exec(raw)
    if (match !== null) return { text: `!${match[1]!.trim()}` }
  }
  const referenceMarker = '\n\n【文件引用（本地真实文件内容'
  const attachmentMarker = '\n\n【文本附件（本地读取后随消息发送'
  const referenceAt = raw.indexOf(referenceMarker)
  const attachmentAt = raw.indexOf(attachmentMarker)
  const cuts = [referenceAt, attachmentAt].filter((index) => index >= 0)
  if (cuts.length === 0) return { text: raw }
  const cut = Math.min(...cuts)
  const notes: string[] = []
  if (referenceAt >= 0) notes.push('原消息含 @ 文件引用：引用正文未回填，发送前会重新读取文件')
  if (attachmentAt >= 0) notes.push('原消息含文本附件：附件未回填，请重新添加')
  return { text: raw.slice(0, cut).trimEnd(), note: `${notes.join('；')}。` }
}

function activeTurnOf(events: readonly SessionEvent[], floorSeq: number): boolean {
  let active = false
  for (const event of events) {
    if (Number(event.seq) <= floorSeq) continue
    if (event.type === 'turn/start') active = true
    else if (event.type === 'turn/end') active = false
  }
  return active
}

function latestUndoRecord(session: Session): UndoRecordView | null {
  let found: UndoRecordView | null = null
  for (const event of session.snapshotEvents()) {
    if ((event.type as string) !== UNDO_RECORD_TYPE) continue
    const data = event.data as {
      targetSeq?: unknown
      markerSeq?: unknown
      shadowedSeqs?: unknown
      prompt?: unknown
      createdAt?: unknown
    }
    if (typeof data.markerSeq !== 'number' || !Array.isArray(data.shadowedSeqs)) continue
    found = {
      seq: Number(event.seq),
      targetSeq: typeof data.targetSeq === 'number' ? data.targetSeq : 0,
      markerSeq: data.markerSeq,
      shadowedSeqs: data.shadowedSeqs.filter((seq): seq is number => typeof seq === 'number'),
      prompt: typeof data.prompt === 'string' ? data.prompt : '',
      createdAt: typeof data.createdAt === 'number' ? data.createdAt : 0,
    }
  }
  return found
}

function riskyTaskFacts(store: EngineStore | undefined, sessionId: string): { code: string; message: string } | null {
  if (store === undefined) return null
  try {
    const claim = store.db.prepare(
      `SELECT 1 AS hit FROM task_claims
        WHERE session_id = ? AND status IN ('ACTIVE', 'RECONCILE_REQUIRED')
        LIMIT 1`,
    ).get(sessionId) as { hit?: number } | undefined
    if (claim !== undefined) {
      return {
        code: 'conversation-has-claim',
        message: '当前会话有活跃的任务占用 / 待对账 claim：先在任务页对账或等任务结束，撤销不会碰真实任务。',
      }
    }
    const unknownTool = store.db.prepare(
      `SELECT 1 AS hit FROM tool_calls t
         JOIN task_claims c ON c.task_id = t.task_id
        WHERE c.session_id = ? AND upper(t.status) = 'UNKNOWN'
        LIMIT 1`,
    ).get(sessionId) as { hit?: number } | undefined
    if (unknownTool !== undefined) {
      return {
        code: 'conversation-has-unknown',
        message: '当前会话有 UNKNOWN 执行事实：先对账再撤销，避免把未确认的副作用当成可回退的对话。',
      }
    }
    const sentSideEffect = store.db.prepare(
      `SELECT 1 AS hit FROM side_effect_intents s
         JOIN task_claims c ON c.task_id = s.task_id
        WHERE c.session_id = ? AND upper(s.status) IN ('SENT', 'UNKNOWN')
        LIMIT 1`,
    ).get(sessionId) as { hit?: number } | undefined
    if (sentSideEffect !== undefined) {
      return {
        code: 'conversation-has-side-effect',
        message: '当前会话有已发出的副作用：撤销只影响对话上下文，不会回滚真实结果；请先到任务页确认。',
      }
    }
    return null
  } catch {
    // 读库失败不能把「可能有风险」说成安全：fail closed。
    return {
      code: 'conversation-check-failed',
      message: '无法核对任务 / 副作用状态：为安全起见暂不撤销（不会删除任何真实结果）。',
    }
  }
}

function toUsageSumByModel(totals: UsageModelTotalsRecord): UsageSumByModel {
  const classified = totals.estimatedEntries + totals.unavailableEntries
  return {
    provider_id: totals.providerId,
    model_id: totals.modelId,
    input_tokens: totals.inputTokens,
    output_tokens: totals.outputTokens,
    cached_tokens: totals.cachedTokens,
    reasoning_tokens: totals.reasoningTokens,
    entry_count: totals.entryCount,
    exact_entries: Math.max(0, totals.entryCount - classified),
    estimated_entries: totals.estimatedEntries,
    unavailable_entries: totals.unavailableEntries,
  }
}

function usageViewOf(usage: TokenUsage | undefined): SessionSideQuestionUsageView | null {
  if (usage === undefined) return null
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cachedTokens: usage.cacheReadTokens ?? 0,
    reasoningTokens: usage.reasoningTokens ?? 0,
    mark: 'exact',
  }
}

function failure(code: string, message: string): SessionSideQuestionResponse {
  return { ok: false, code, message }
}

function undoFailure(code: string, message: string): SessionUndoResponse {
  return { ok: false, code, message }
}

function redoFailure(code: string, message: string): SessionRedoResponse {
  return { ok: false, code, message }
}

export function apply(ctx: Context, config: ConversationCommandsConfig = {}): void {
  const service = new ConversationCommands(ctx, config)
  ctx.provide('conversationCommands', service)

  const commands = (ctx as unknown as {
    commands?: {
      register(definition: {
        name: string
        description: string
        handler: (invocation: { agent: Agent; rawInput: string }) => Promise<{ kind: 'success' | 'error'; text: string }>
      }): () => void
    }
  }).commands
  if (commands === undefined) throw new Error('conversation-commands: 必需服务 commands 缺失（组合行顺序 / 注入失败）')

  commands.register({
    name: 'btw',
    description: 'Ask a side question with the current context; the answer never enters later turns',
    handler: async (invocation) => {
      const question = invocation.rawInput.trim()
      if (question.length === 0) return { kind: 'error', text: '用法：/btw <问题>' }
      const result = await service.sideQuestion({ sessionId: String(invocation.agent.id), question })
      if (!result.ok) return { kind: 'error', text: result.message ?? '旁问失败。' }
      return { kind: 'success', text: result.answer ?? '' }
    },
  })
  commands.register({
    name: 'undo',
    description: 'Revert the latest pure-chat input (history is kept; prompt returns to the composer)',
    handler: async (invocation) => {
      if (invocation.rawInput.trim().length > 0) return { kind: 'error', text: '用法：/undo' }
      const result = await service.undo({ sessionId: String(invocation.agent.id) })
      if (!result.ok) return { kind: 'error', text: result.message ?? '撤销失败。' }
      return { kind: 'success', text: `已撤销。原输入：\n${result.prompt ?? ''}` }
    },
  })
  commands.register({
    name: 'redo',
    description: 'Restore the latest pure-chat revert before new input is sent',
    handler: async (invocation) => {
      if (invocation.rawInput.trim().length > 0) return { kind: 'error', text: '用法：/redo' }
      const result = await service.redo({ sessionId: String(invocation.agent.id) })
      if (!result.ok) return { kind: 'error', text: result.message ?? '重做失败。' }
      return { kind: 'success', text: result.message ?? '已恢复。' }
    },
  })
  commands.register({
    name: 'editor',
    description: 'Edit the current draft in your local $EDITOR (REPL / desktop only)',
    handler: async (invocation) => {
      if (invocation.rawInput.trim().length > 0) return { kind: 'error', text: '用法：/editor' }
      const result = await service.editPrompt({})
      if (!result.ok) return { kind: 'error', text: result.message ?? '编辑器不可用。' }
      return { kind: 'success', text: `编辑器已返回草稿（${String(Array.from(result.text ?? '').length)} 字）；不会自动执行。` }
    },
  })

  ctx.effect(function* lifecycle() {
    yield async () => {
      await service.dispose()
    }
  }, 'conversation-commands lifecycle')
}
