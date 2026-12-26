import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@personal/runtime-core/chat-contract'

export type ScriptedTurn =
  | { kind: 'text'; text: string; usage?: Record<string, number> | null }
  | {
      kind: 'tool-calls'
      calls: Array<{ id: string; name?: string; args: unknown }>
      usage?: Record<string, number> | null
    }
  | { kind: 'error'; message: string; code?: string; status?: number; text?: string }

/** 剧本化假模型：每次 `stream()` 消费一条剧本（用完了就固定文本收尾，避免测试挂住）。 */
export class ScriptedAdapter extends LlmAdapter {
  readonly calls: GenerateOptions[] = []
  /** 声明模型支持的推理档位（缺省 = 不声明；dsh 会拒绝显式 effort）。 */
  private readonly reasoningEfforts: string[]
  private readonly script: ScriptedTurn[]
  private consumed = 0

  constructor(script: ScriptedTurn[] = [], options: { reasoningEfforts?: string[] } = {}) {
    super()
    this.script = script
    this.reasoningEfforts = options.reasoningEfforts ?? []
  }

  /** 测试用模型元数据：只影响「支持哪些 reasoningEffort」的校验，不改变流式剧本。 */
  override async resolveModel(provider: string, model: string): Promise<{
    provider: string
    id: string
    name: string
    reasoning?: { efforts: Array<{ id: never; name: string }> }
  }> {
    const effortIds = this.reasoningEfforts.map((id) => ({ id: id as never, name: id }))
    return {
      provider,
      id: model,
      name: model,
      ...(effortIds.length === 0 ? {} : { reasoning: { efforts: effortIds } }),
    }
  }

  /** 追加剧本（中途要改戏路的用例用）。 */
  push(...turns: ScriptedTurn[]): void {
    this.script.push(...turns)
  }

  /**
   * 换一段全新剧本（分阶段用例：上一阶段实际消费了几条不再影响下一阶段）。
   *
   * 只控制测试剧本的读取位置，不改任何产品行为。
   */
  setScript(turns: ScriptedTurn[]): void {
    this.script.length = 0
    this.script.push(...turns)
    this.consumed = 0
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.calls.push(options)
    const turn = this.script[this.consumed] ?? { kind: 'text', text: '（剧本结束）' }
    this.consumed += 1

    if (turn.kind === 'error') {
      // 半截正文先流出去，再以 error finish 收尾：真实场景就是这样（流到一半上游断了）。
      // dsh 只把它记成 `assistant/attempt`（不进派生历史），所以下一个请求看不到它。
      if (turn.text !== undefined && turn.text.length > 0) {
        yield { type: 'text-delta', index: 0, text: turn.text }
      }
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            message: turn.message,
            code: turn.code ?? 'SERVER_ERROR',
            ...(turn.status === undefined ? {} : { status: turn.status }),
          },
        },
      }
      return
    }

    if (turn.kind === 'text') {
      yield { type: 'text-delta', index: 0, text: turn.text }
      if (turn.usage !== null) {
        yield {
          type: 'usage',
          usage: {
            inputTokens: turn.usage?.inputTokens ?? 120,
            outputTokens: turn.usage?.outputTokens ?? 30,
            ...(turn.usage?.cacheReadTokens === undefined ? {} : { cacheReadTokens: turn.usage.cacheReadTokens }),
            ...(turn.usage?.reasoningTokens === undefined ? {} : { reasoningTokens: turn.usage.reasoningTokens }),
          },
        }
      }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }

    let index = 0
    for (const call of turn.calls) {
      const id = ToolCallId(call.id)
      const name = call.name ?? 'run_command'
      const args = JSON.stringify(call.args)
      yield { type: 'block-start', index, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index, id, name, argumentsDelta: args }
      yield { type: 'block-end', index, block: { type: 'tool-call', id, name, arguments: args } }
      index += 1
    }
    if (turn.usage !== null) {
      yield {
        type: 'usage',
        usage: {
          inputTokens: turn.usage?.inputTokens ?? 200,
          outputTokens: turn.usage?.outputTokens ?? 40,
          ...(turn.usage?.cacheReadTokens === undefined ? {} : { cacheReadTokens: turn.usage.cacheReadTokens }),
          ...(turn.usage?.reasoningTokens === undefined ? {} : { reasoningTokens: turn.usage.reasoningTokens }),
        },
      }
    }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }
}

