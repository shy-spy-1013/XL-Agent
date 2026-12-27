import { isReplyQuoteContextBlockText, parseReplyQuoteBlockMeta } from '@personal/event-bus/reply-quote'
import { extractUploadedFilesFromContent, isUploadedFilesContextBlockText } from '@personal/document-reader'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'


type RequestMessage = GenerateOptions['messages'][number]
type ContentBlock = RequestMessage['content'][number]

function receiptIds(text: string, tool: string): string[] {
  // 正文后的编号属于本条记忆，“替换”后的编号只说明旧版本。
  const primary = (line: string) =>
    [...line.matchAll(/（id:\s*(pmem_[0-9a-f]{12})(?:，替换\s*pmem_[0-9a-f]{12})?）/gu)].at(-1)?.[1]
  if (tool === 'save_memory') {
    const id = primary(text)
    return id ? [id] : []
  }
  return [...new Set(text.split(/\r?\n/u).flatMap(line => {
    const id = primary(line)
    return id ? [id] : line.match(/\bpmem_[0-9a-f]{12}\b/gu) ?? []
  }))]
}

/** 仅投影外发消息。调用编号可跨轮复用，记住原调用的位置并按结果逐一消费。 */
export function redactRemovedMemoryToolReceipts(
  messages: readonly RequestMessage[],
  isMemoryActive: (id: string) => boolean,
): { messages: RequestMessage[]; redacted: number } {
  const next = [...messages]
  const calls = new Map<string, { index: number; block: number; name: string }>()
  const active = new Map<string, boolean>()
  const inactive = (id: string) => {
    if (!active.has(id)) {
      try { active.set(id, isMemoryActive(id)) } catch { active.set(id, false) }
    }
    return !active.get(id)
  }
  let redacted = 0
  messages.forEach((message, index) => {
    if (message.role === 'assistant') {
      calls.clear()
      message.content.forEach((part, block) => {
        if (part.type === 'tool-call' && ['save_memory', 'search_memory', 'forget_memory'].includes(part.name)) {
          calls.set(String(part.id), { index, block, name: part.name })
        }
      })
      return
    }
    if (message.role !== 'tool') return
    const call = calls.get(String(message.toolCallId))
    if (!call) return
    calls.delete(String(message.toolCallId))
    const receipt = message.content.map(b => b.type === 'text' ? b.text : '').join('\n')
    const ids = receiptIds(receipt, call.name)
    const removed = ids.filter(inactive)
    if (!removed.length) return
    const names = removed.join('、')
    let text = '（记忆条目 ' + names + ' 已移出或彻底清除，原回执内容已遮盖，不再发送给模型。）'
    if (call.name === 'save_memory') {
      const source = next[call.index]!
      const args = JSON.stringify({ redacted: true, id: removed[0], note: '该记忆已移出或清除，原参数已遮盖' })
      next[call.index] = { ...source, content: source.content.map((part, i) =>
        i === call.block && part.type === 'tool-call' ? { ...part, arguments: args } : part) } as RequestMessage
    } else if (call.name === 'forget_memory') {
      text = '（已忘掉记忆条目 ' + names + '，原记忆正文已遮盖，不再发送给模型。）'
    } else if (removed.length < ids.length) {
      // 列表项的正文可以换行，编号在正文末尾，整项遮盖避免残留前半段。
      const lines = receipt.split(/\r?\n/u)
      const rows: string[] = []
      let inItem = false
      for (const line of lines) {
        if (line.startsWith('- ')) inItem = true
        else if (inItem && !receiptIds(rows.at(-1)!, call.name).length) {
          rows[rows.length - 1] += '\n' + line
          continue
        } else inItem = false
        rows.push(line)
      }
      text = rows.map(line => {
        const hidden = receiptIds(line, call.name).filter(inactive)
        return hidden.length ? '- （记忆 ' + hidden.join('、') + ' 已移出或彻底清除，原内容已遮盖）' : line
      }).join('\n')
    }
    next[index] = { ...message, content: [{ type: 'text', text }] }
    redacted++
  })
  return { messages: next, redacted }
}

export const ASSISTANT_MATERIAL_KEEP_ROUNDS = 2

/** 便条比原文还长就没必要替换。 */
const MIN_ELIDE_CHARS = 300

function mailParameters(args: Record<string, unknown>, key: 'uid' | 'query'): string {
  const fields = [key, 'folder', 'accountId'].flatMap((name) => {
    const value = args[name]
    return (typeof value === 'string' && value.length > 0) || (name === 'uid' && typeof value === 'number')
      ? [`${name}=${JSON.stringify(value)}`] : []
  })
  return fields.length ? `（${fields.join('，')}）` : ''
}

function reread(tool: string, keys: string[]) {
  return (args: Record<string, unknown>) => {
    const params = Object.fromEntries(keys.filter(key => args[key] !== undefined).map(key => [key, args[key]]))
    return '旧材料已移出，需要时请用 ' + tool + ' 重查，原参数 ' + JSON.stringify(params).slice(0, 200) + '。'
  }
}

const MATERIAL_TOOLS: Record<string, (args: Record<string, unknown>) => string> = {
  drive_read: reread('drive_read', ['path']),
  drive_list: reread('drive_list', ['path']),
  search_clippings: reread('search_clippings', ['query', 'kind', 'category', 'limit']),
  manage_todo: reread('manage_todo', ['action', 'status', 'query']),
  manage_ledger: reread('manage_ledger', ['action', 'op', 'scope', 'month', 'year', 'fromDate', 'toDate', 'kind', 'category', 'query']),
  read_attachment: (args) => {
    const name = typeof args.attachmentId === 'string' ? `附件 ${args.attachmentId}` : '附件'
    const entry = typeof args.entry === 'string' ? ` 里的「${args.entry}」` : ''
    const range = typeof args.from === 'number' || typeof args.to === 'number'
      ? ` 第 ${args.from ?? '?'}–${args.to ?? '?'} 段`
      : ''
    return `这里原有读取${name}${entry}${range}的内容，已移出；需要细节请用 read_attachment 按同样参数重新读取。`
  },
  web_search: (args) => {
    const query = typeof args.query === 'string' ? `「${args.query}」` : ''
    return `这里原有网页搜索${query}的结果，已移出；需要细节请重新搜索，或用 web_fetch 打开具体网页。`
  },
  browse_web: (args) => `网页${typeof args.url === 'string' ? args.url : ''}的浏览内容已移出，需要时请用 browse_web 重新打开。`,
  web_fetch: (args) => {
    const url = typeof args.url === 'string' ? ` ${args.url}` : ''
    return `这里原有抓取网页${url}的正文，已移出；需要细节请用 web_fetch 重新打开。`
  },
  mail_read: (args) => `这里原有的邮件正文${mailParameters(args, 'uid')}已移出，需要时请调用 mail_read 重读。`,
  mail_search: (args) => `这里原有的邮件目录${mailParameters(args, 'query')}已移出，需要时请调用 mail_search 重查。`,
  search_memory: () => '这里原有读出的个人记忆，已移出；需要时请再调用 search_memory。',
  read_session_event: (args) => {
    const ids = Array.isArray(args.ids) ? args.ids.filter((id) => typeof id === 'string').join('、') : ''
    return `这里原有读出的往事${ids.length > 0 ? ` ${ids}` : ''}，已移出；需要时请再调用 read_session_event。`
  },
}

export const FALLBACK_OMITTED_NOTE = '（说明：本对话更早有一部分内容这次暂时没带上。需要时可以用 read_session_event 查往事，或请用户补充。）'

function textLength(content: readonly ContentBlock[]): number {
  let total = 0
  for (const block of content) {
    if (block.type === 'text') total += block.text.length
  }
  return total
}

function isHumanTurnStart(message: RequestMessage): boolean {
  if (message.role !== 'user') return false
  const source = (message as { source?: { kind?: unknown } }).source
  return source === undefined || source.kind === 'user'
}

/**
 * 同一轮里的插话（steer）：每个 `turn/start` 之后第一条用户发言才是一轮的开头，
 * 同一轮里后来追加的用户发言都是插话，不算新的一轮。
 */
export function steeredUserMessageIds(events: readonly { type: string; data?: unknown }[]): Set<string> {
  const steered = new Set<string>()
  let opened = false
  for (const event of events) {
    if (event.type === 'turn/start') {
      opened = false
      continue
    }
    if (event.type !== 'user/message') continue
    const data = event.data as { id?: unknown; source?: { kind?: unknown } } | null | undefined
    const kind = data?.source?.kind
    if (kind !== undefined && kind !== 'user') continue
    if (!opened) {
      opened = true
      continue
    }
    if (typeof data?.id === 'string') steered.add(data.id)
  }
  return steered
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function uploadedFilesNote(text: string): string {
  const { files } = extractUploadedFilesFromContent([{ type: 'text', text: '' }, { type: 'text', text }])
  const names = files.map((file) => `《${file.name}》（attachmentId: ${file.attachmentId}）`).join('、')
  return `这里原有用户上传的附件${names.length > 0 ? ` ${names}` : ''}的内容，已移出；需要细节请用 read_attachment 重新读取。`
}

/**
 * ① 把最近 `keepRounds` 轮之前的材料换成便条。一轮 = 从一条用户发言起到下一条用户发言前。
 * 返回新数组（只在有改动时复制消息对象），原消息对象不改。
 */
export function elideOldMaterials(
  messages: readonly RequestMessage[],
  keepRounds: number = ASSISTANT_MATERIAL_KEEP_ROUNDS,
  steeredIds: ReadonlySet<string> = new Set(),
): { messages: RequestMessage[]; elided: number } {
  return projectMaterials(messages, keepRounds, steeredIds)
}

export const MIN_ELIDE_NEW_SAVINGS_CHARS = 3_600
export const MAX_ELIDE_TAIL_BUST_RATIO = 0.5

interface MaterialState { previouslyElidedKeys: Set<string> }

export function elideOldMaterialsCacheAware(
  messages: readonly RequestMessage[],
  keepRounds: number,
  steeredIds: ReadonlySet<string>,
  state: MaterialState,
  nearHardLine = false,
) {
  return projectMaterials(messages, keepRounds, steeredIds, state, nearHardLine)
}

function projectMaterials(
  messages: readonly RequestMessage[],
  keepRounds: number,
  steeredIds: ReadonlySet<string>,
  state?: MaterialState,
  nearHardLine = false,
): { messages: RequestMessage[]; elided: number } {
  const keep = Math.max(1, Math.trunc(keepRounds))
  const starts: number[] = []
  messages.forEach((message, index) => {
    if (!isHumanTurnStart(message)) return
    const id = (message as { id?: unknown }).id
    if (typeof id === 'string' && steeredIds.has(id)) return
    starts.push(index)
  })
  const boundary = starts[starts.length - keep] ?? 0
  const previous = state?.previouslyElidedKeys
  if (!boundary && !previous?.size) return { messages: [...messages], elided: 0 }
  const next = [...messages]
  const pending: { saved: number; key: string; index: number; block?: number; text: string }[] = []
  let elided = 0
  const apply = ({ index, block, text }: typeof pending[number]) => {
    const message = next[index]!
    if (message === messages[index]) elided++
    const content = block === undefined ? [{ type: 'text', text }] : message.content.with(block, { type: 'text', text })
    next[index] = { ...message, content } as RequestMessage
  }
  const consider = (key: string, index: number, before: number, text: string, block?: number) => {
    const note = { saved: before - text.length, key, index, text, ...(block === undefined ? {} : { block }) }
    if (!previous || previous.has(key)) return apply(note)
    if (index >= boundary) return
    pending.push(note)
  }

  const callArgs = new Map<string, { name: string; args: Record<string, unknown> }>()
  messages.forEach((message, index) => {
    if (index >= boundary && !previous?.size) return
    const id = (message as { id?: string }).id
    // 按请求顺序配对，避免后续轮次复用调用编号，导致旧邮件便条指向另一封信。
    if (message.role === 'assistant') {
      callArgs.clear()
      for (const block of message.content) {
        if (block.type === 'tool-call') callArgs.set(String(block.id), { name: block.name, args: parseArgs(block.arguments) })
      }
      return
    }
    if (message.role === 'tool') {
      const call = callArgs.get(String(message.toolCallId))
      if (call === undefined) return
      const describe = MATERIAL_TOOLS[call.name]
      if (describe === undefined || textLength(message.content) < MIN_ELIDE_CHARS) return
      // 只为可重读的结果留便条，不能诱导模型重放写操作。
      const { action, op } = call.args
      if (call.name === 'manage_todo' && action !== 'list') return
      if (call.name === 'manage_ledger' && action !== 'list' && action !== 'summary' && action !== 'export'
        && !(action === 'config' && op === 'list_config')) return
      let text: string
      if (call.name === 'manage_ledger' && action === 'export') {
        const receipt = message.content.map(b => b.type === 'text' ? b.text : '').join('')
        const ref = /已生成《[^》\n]+》(?:（文件编号 [^）\n]+）)?(?=，共)/u.exec(receipt)?.[0]
        if (!ref) return
        text = ref + '。请在对话文件中查看，不要重复调用 manage_ledger(action="export") 重新生成文件，如需查看数字请用 manage_ledger(action="summary")。'
      } else text = describe(call.args)
      const key = 'tool:' + (id ?? (index + ':' + message.toolCallId))
      return consider(key, index, textLength(message.content), text)
    }
    if (message.role === 'user') {
      message.content.forEach((block, blockIndex) => {
        if (block.type !== 'text' || blockIndex === 0 || block.text.length < MIN_ELIDE_CHARS) return
        const note = (text: string) => {
          const key = 'user:' + (id ?? index) + ':' + blockIndex
          consider(key, index, block.text.length, text, blockIndex)
        }
        if (isReplyQuoteContextBlockText(block.text)) {
          const meta = parseReplyQuoteBlockMeta(block.text)
          const task = meta?.role === 'bg-task-result' && meta.taskId
            ? '，详情可用 get_background_task(id=' + JSON.stringify(meta.taskId) + ') 补读' : ''
          return note('（此前引用 seq=' + (meta?.targetSeq ?? '未知') + ' 的内容已移出' + task + '。）')
        }
        if (!isUploadedFilesContextBlockText(block.text)) return
        return note(uploadedFilesNote(block.text))
      })
    }
  })
  if (previous && pending.length) {
    // 从后往前累计可节约量，选满足缓存门槛的最长后缀。
    let begin = pending.length
    let saved = 0
    let tail = 0
    let end = next.length
    for (let i = pending.length - 1; i >= 0; i--) {
      const note = pending[i]!
      saved += note.saved
      while (end > note.index + 1) {
        const msg = next[--end]!
        tail += textLength(msg.content)
        for (const b of msg.content) if (b.type === 'tool-call') tail += b.arguments.length
      }
      const rest = note.block === undefined ? 0 : textLength(next[note.index]!.content.slice(note.block + 1))
      if (nearHardLine || keep === 1 || (saved >= MIN_ELIDE_NEW_SAVINGS_CHARS && saved >= (tail + rest) * MAX_ELIDE_TAIL_BUST_RATIO)) begin = i
    }
    for (const note of pending.slice(begin)) {
      previous.add(note.key)
      apply(note)
    }
  }
  return { messages: next, elided }
}

/**
 * ⑥ 整理失败兜底：剔除指定的最早一段消息（工具调用与返回成对剔除），在剩下的第一条用户发言前面加便条。
 */
export function dropOldestForFallback(
  messages: readonly RequestMessage[],
  droppedIds: ReadonlySet<string>,
): { messages: RequestMessage[]; dropped: number } {
  if (droppedIds.size === 0) return { messages: [...messages], dropped: 0 }
  const isDropped = (message: RequestMessage): boolean => {
    const id = (message as { id?: unknown }).id
    return typeof id === 'string' && droppedIds.has(id) && message.role !== 'system'
  }
  /**
   * 工具返回跟着它前面最近的那条助手消息走（按位置配对，不按调用 id：
   * 有的服务商会在不同轮次重复用同一个 id，按 id 剔除会误删被保留调用的返回）。
   * 前面没有助手消息的孤立返回一并剔除。
   */
  let ownerDropped = true
  let dropped = 0
  const kept = messages.filter((message) => {
    let drop: boolean
    if (message.role === 'tool') {
      drop = ownerDropped
    } else {
      drop = isDropped(message)
      if (message.role === 'assistant') ownerDropped = drop
      else if (message.role !== 'system') ownerDropped = false
    }
    if (drop) dropped += 1
    return !drop
  })
  if (dropped === 0) return { messages: kept, dropped }
  const firstUser = kept.findIndex((message) => message.role === 'user')
  if (firstUser >= 0) {
    const target = kept[firstUser]!
    kept[firstUser] = { ...target, content: [{ type: 'text', text: FALLBACK_OMITTED_NOTE }, ...target.content] } as RequestMessage
  }
  return { messages: kept, dropped }
}

/** ① 保留轮数：配置优先，其次环境变量 `ASSISTANT_MATERIAL_KEEP_ROUNDS`（评测对比 1 / 2 轮用），默认 2。 */
export function resolveMaterialKeepRounds(configured: number | undefined, env: string | undefined = process.env.ASSISTANT_MATERIAL_KEEP_ROUNDS): number {
  if (typeof configured === 'number' && Number.isFinite(configured) && configured >= 1) return Math.trunc(configured)
  const fromEnv = Number(env)
  if (env !== undefined && Number.isFinite(fromEnv) && fromEnv >= 1) return Math.trunc(fromEnv)
  return ASSISTANT_MATERIAL_KEEP_ROUNDS
}
