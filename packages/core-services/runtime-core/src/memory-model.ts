import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from './chat-contract.ts'
import { redactText } from './secret-redaction.ts'


export interface MemoryModelUsage {
  input_tokens: number
  output_tokens: number
  cached_tokens: number
  reasoning_tokens: number
}

export interface MemoryModelResult {
  text: string
  providerId: string
  modelId: string
  usage: MemoryModelUsage
  costReporting: 'estimated'
}

export interface MemoryModelPortOptions {
  stream?: (options: GenerateOptions) => AsyncIterable<StreamChunk>
  provider: string
  model: string
  timeoutMs?: number
  maxTokens?: number
}

const SYSTEM_PROMPT = [
  '你是个人 Agent 引擎的记忆整理助手。',
  '你只能阅读用户消息里给出的脱敏摘要与哈希引用；不得假设未提供的事实。',
  '不得建议自动激活规则、扩权、删除证据或绕过用户批准；不得输出原始案例内容。',
  '只输出简洁的中文摘要（不超过 500 字），说明可归纳的流程 / 重复 / 冲突与需要人工确认的点。',
].join('\n')

/**
 * dsh `TokenUsage`（camelCase）→ 用量账本的 snake_case 口径。
 *
 * 个人记忆的后台提炼与记忆整理共用同一列账格式（`usage_ledger` 的 provider_extras）。
 */
export function ledgerUsageOf(usage: {
  inputTokens?: number | null
  outputTokens?: number | null
  cacheReadTokens?: number | null
  cacheWriteTokens?: number | null
  reasoningTokens?: number | null
}): MemoryModelUsage {
  return {
    input_tokens: Number(usage.inputTokens ?? 0),
    output_tokens: Number(usage.outputTokens ?? 0),
    cached_tokens: Number(usage.cacheReadTokens ?? 0) + Number(usage.cacheWriteTokens ?? 0),
    reasoning_tokens: Number(usage.reasoningTokens ?? 0),
  }
}

function usageOf(chunk: {
  usage: {
    inputTokens?: number | null
    outputTokens?: number | null
    cacheReadTokens?: number | null
    cacheWriteTokens?: number | null
    reasoningTokens?: number | null
  }
}): MemoryModelUsage {
  return ledgerUsageOf(chunk.usage)
}

/** 组合里的 LLM seam（缺省 = 无模型；纯传输 / 测试组合不会走到这里）。 */
export function memoryModelStreamFromContext(ctx: unknown): ((options: GenerateOptions) => AsyncIterable<StreamChunk>) | undefined {
  try {
    const llm = (ctx as { get(name: string): unknown }).get('llm') as
      | {
        stream?: (options: GenerateOptions) => AsyncIterable<StreamChunk>
      }
      | undefined
    if (llm === undefined || llm.stream === undefined) return undefined
    /**
     * 必须绑定 `this`：dsh 的 `LlmRuntime.stream()` 内部读 `this.streamWithRegistration`
     * （再走 `llm/stream` waterfall）。把方法摘出来后直接调用会丢 `this`，真实请求报
     * `Cannot read properties of undefined (reading 'streamWithRegistration')`——
     * 这正是 T04 验收 R4 的生产 BLOCKED 根因。`bind` 不改变调用面（同一 service / 同一中间件）。
     */
    return llm.stream.bind(llm)
  } catch {
    return undefined
  }
}

export function createMemoryModelPort(options: MemoryModelPortOptions): {
  synthesize(input: {
    purpose: 'WORKFLOW_FROM_TASKS' | 'POST_COMPLETION'
    taskBriefs: Array<{
      taskId: string
      title: string
      objective: string | null
      stepTitles: string[]
      contractHash: string
    }>
    notes: string | null
  }): Promise<MemoryModelResult>
  summarize(input: {
    kind: string
    date: string
    excerpts: Array<{
      assetId: string
      assetKind: string
      state: string
      scope: string
      text: string
      contentHash: string
    }>
  }): Promise<MemoryModelResult>
} | undefined {
  if (options.stream === undefined) return undefined
  const stream = options.stream
  const timeoutMs = Math.max(1_000, Math.trunc(options.timeoutMs ?? 30_000))
  const maxTokens = Math.max(64, Math.trunc(options.maxTokens ?? 900))

  const call = async (prompt: string): Promise<MemoryModelResult> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()
    try {
      let text = ''
      let usage: MemoryModelUsage = { input_tokens: 0, output_tokens: 0, cached_tokens: 0, reasoning_tokens: 0 }
      const iterator = stream({
        provider: options.provider,
        model: options.model,
        messages: [createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } })],
        system: SYSTEM_PROMPT,
        maxTokens,
        signal: controller.signal,
      })
      for await (const chunk of iterator) {
        if (chunk.type === 'text-delta') text += chunk.text
        else if (chunk.type === 'usage') usage = usageOf(chunk)
        else if (chunk.type === 'finish' && chunk.reason.kind === 'error') {
          throw new Error(String(chunk.reason.failure.message ?? 'model_error'))
        }
      }
      const summary = redactText(text.trim()).slice(0, 1_000)
      if (summary.length === 0) throw new Error('模型没有返回任何摘要')
      return {
        text: summary,
        providerId: options.provider,
        modelId: options.model,
        usage,
        costReporting: 'estimated',
      }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    async synthesize(input) {
      const lines = [
        '【任务】来源任务的脱敏摘要（不要假设未给出的内容）',
      ]
      for (const task of input.taskBriefs) {
        lines.push(`- task_id: ${task.taskId}`)
        lines.push(`  title: ${redactText(task.title)}`)
        if (task.objective !== null) lines.push(`  objective: ${redactText(task.objective)}`)
        lines.push(`  steps: ${task.stepTitles.map((title) => redactText(title)).join(' → ') || '（无步骤）'}`)
        lines.push(`  contract_hash: ${task.contractHash}`)
      }
      if (input.notes !== null && input.notes.trim().length > 0) {
        lines.push('', `【用户说明】${redactText(input.notes.trim())}`)
      }
      lines.push('', '请归纳可复用流程的要点、需要人工确认的分支与验收点；不要生成可执行命令。')
      return await call(lines.join('\n'))
    },
    async summarize(input) {
      const lines = [
        `【整理周期】kind=${input.kind} date=${input.date}`,
        '【规则摘录（仅这些内容被允许外发）】',
      ]
      for (const excerpt of input.excerpts) {
        lines.push(`--- ${excerpt.assetId} (${excerpt.assetKind}/${excerpt.state}/${excerpt.scope}) hash=${excerpt.contentHash} ---`)
        lines.push(redactText(excerpt.text))
      }
      if (input.excerpts.length === 0) lines.push('（无可用摘录）')
      lines.push('', '请给出重复 / 冲突 / 过度泛化 / 失效的观察与需要人工确认的点；不要建议自动激活或删除。')
      return await call(lines.join('\n'))
    },
  }
}

const SEMANTIC_SYSTEM_PROMPT = [
  '你是严格的规则语义检查器。',
  '只依据用户消息里给出的规则正文与脱敏证据判断，不得假设未提供的事实，不得扩权、',
  '不得建议自动激活 / 停用 / 删除规则，也不得输出原始案例内容。',
  '输出第一行必须是 VERDICT: PASS 或 VERDICT: FAIL，随后用一句话说明理由。',
].join('\n')

interface SemanticCheckPort {
  check(input: {
    rule: {
      enforcementId: string
      assetId: string
      version: number
      kind: string
      validatorRef: string | null
      workflowStepId: string | null
      onFailure: string
    }
    ruleText: string | null
    evidence: string[]
    taskId: string | null
    runId: string | null
    stepId: string | null
  }): Promise<{
    status: 'PASS' | 'FAIL' | 'ERROR' | 'NOT_RUN'
    evidence?: Record<string, unknown>
    summary?: string
    usage?: {
      providerId: string
      modelId: string
      usage: unknown
      costReporting: string
    }
  }>
}

export interface MemorySemanticCheckPortOptions {
  stream: (options: GenerateOptions) => AsyncIterable<StreamChunk>
  provider: string
  model: string
  timeoutMs?: number
  maxTokens?: number
}

export function createMemorySemanticCheckPort(options: MemorySemanticCheckPortOptions): SemanticCheckPort {
  const stream = options.stream
  const timeoutMs = Math.max(1_000, Math.trunc(options.timeoutMs ?? 30_000))
  const maxTokens = Math.max(64, Math.trunc(options.maxTokens ?? 400))
  const modelLabel = `${options.provider}/${options.model}`

  return {
    async check(input) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      timer.unref?.()
      try {
        const ruleText = redactText(input.ruleText ?? '（规则正文缺失）').slice(0, 2_000)
        const evidence = input.evidence.slice(0, 20).map((ref) => redactText(ref).slice(0, 500))
        const prompt = [
          '【当前规则】',
          `kind=${input.rule.kind} asset=${input.rule.assetId} version=${String(input.rule.version)} on_failure=${String(input.rule.onFailure)}`,
          ruleText,
          '',
          '【脱敏证据引用】',
          evidence.length === 0 ? '（无）' : evidence.join('\n'),
          '',
          '请判断当前产出是否满足该规则，只输出一行 VERDICT: PASS 或 VERDICT: FAIL，然后一句话理由。',
        ].join('\n')
        let text = ''
        let usage: MemoryModelUsage = { input_tokens: 0, output_tokens: 0, cached_tokens: 0, reasoning_tokens: 0 }
        const iterator = stream({
          provider: options.provider,
          model: options.model,
          messages: [createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } })],
          system: SEMANTIC_SYSTEM_PROMPT,
          maxTokens,
          signal: controller.signal,
        })
        for await (const chunk of iterator) {
          if (chunk.type === 'text-delta') text += chunk.text
          else if (chunk.type === 'usage') usage = usageOf(chunk)
          else if (chunk.type === 'finish' && chunk.reason.kind === 'error') {
            throw new Error(String(chunk.reason.failure.message ?? 'model_error'))
          }
        }
        const verdictText = redactText(text.trim()).slice(0, 1_000)
        const status = /VERDICT:\s*PASS/iu.test(verdictText)
          ? 'PASS'
          : /VERDICT:\s*FAIL/iu.test(verdictText)
            ? 'FAIL'
            : 'NOT_RUN'
        return {
          status,
          evidence: {
            reason: status === 'NOT_RUN' ? 'verdict_unparseable' : 'semantic_verdict',
            model: modelLabel,
            rule_asset_id: input.rule.assetId,
            rule_version: input.rule.version,
            verdict_text: verdictText.slice(0, 500),
            redaction: 'refs_only',
          },
          summary: verdictText.length === 0
            ? '模型没有返回语义结论（NOT_RUN，不冒充 PASS）'
            : verdictText.slice(0, 500),
          usage: {
            providerId: options.provider,
            modelId: options.model,
            usage,
            costReporting: 'estimated',
          },
        }
      } catch (error) {
        return {
          status: 'ERROR',
          evidence: {
            reason: 'semantic_check_failed',
            model: modelLabel,
            detail: redactText(error instanceof Error ? error.message : String(error)).slice(0, 500),
          },
          summary: '语义检查调用失败（ERROR，不冒充 PASS）',
        }
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

