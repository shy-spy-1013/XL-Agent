/**
 * 终端 I/O 小工具：密钥掩码、掩码输入、错误可读化。
 * 这些函数不碰凭证服务，也不打印任何明文——chat.ts 只把结果写到终端。
 */

/**
 * 把密钥压成可展示的掩码：保留 `sk-` 这类 2 字符前缀（含连字符）与末 4 位，
 * 其余一律星号。短值整体打码，避免「掩码」反而暴露大部分字符。
 * @param value - 明文密钥。
 * @returns 形如 `sk-****abcd` 的掩码。
 */
export function maskSecret(value: string): string {
  if (value.length === 0) return ''
  if (value.length <= 8) return '****'
  const prefix = /^[a-z]{2}-/u.test(value) ? value.slice(0, 3) : ''
  return `${prefix}****${value.slice(-4)}`
}

export interface MaskedInputStreams {
  input?: NodeJS.ReadStream
  output?: NodeJS.WriteStream
}

/**
 * 掩码读一行：终端里逐字符回显 `*`，Ctrl+C / Ctrl+D 返回 `undefined`。
 * 用 raw mode 自己处理按键，不依赖 readline 的私有回显钩子。
 * 非 TTY（管道 / CI）无法保证不回显，直接返回 `undefined`，由调用方提示改用环境变量。
 * @param prompt - 提示文本（可见）。
 * @param streams - 便于测试注入的输入 / 输出流，默认进程标准流。
 * @returns 输入内容（可能为空串），或用户取消 / 非终端时的 `undefined`。
 */
export async function readMaskedLine(prompt: string, streams: MaskedInputStreams = {}): Promise<string | undefined> {
  const input = streams.input ?? process.stdin
  const output = streams.output ?? process.stdout
  if (input.isTTY !== true || typeof input.setRawMode !== 'function') return undefined

  output.write(prompt)
  const previousRaw = input.isRaw === true
  input.setRawMode(true)
  input.resume()
  input.setEncoding('utf8')

  return await new Promise<string | undefined>((resolve) => {
    let buffer = ''
    const finish = (value: string | undefined): void => {
      input.off('data', onData)
      input.setRawMode(previousRaw)
      input.pause()
      output.write('\n')
      resolve(value)
    }
    const onData = (raw: string | Buffer): void => {
      const text = typeof raw === 'string' ? raw : raw.toString('utf8')
      for (const char of text) {
        if (char === '\r' || char === '\n') {
          finish(buffer)
          return
        }
        if (char === '\u0003' || char === '\u0004') {
          finish(undefined)
          return
        }
        if (char === '\u007f' || char === '\b') {
          if (buffer.length > 0) {
            buffer = buffer.slice(0, -1)
            output.write('\b \b')
          }
          continue
        }
        buffer += char
        output.write('*')
      }
    }
    input.on('data', onData)
  })
}

/**
 * 掩码读一行之后的「确认」输入：**回显**普通字符（不是秘密），回车结束。
 *
 * 为什么不用 readline：REPL 已经持有一个 readline 接口在读 stdin，再建一个会抢流。
 * 这里复用 {@link readMaskedLine} 的 raw-mode 按键处理，只把回显从 `*` 改成原字符。
 * 非 TTY / 用户取消返回 `undefined`，调用方按**保守方向**处理（不动用户的文件）。
 * @param prompt - 提示文本（可见）。
 * @param streams - 便于测试注入的输入 / 输出流，默认进程标准流。
 * @returns 输入内容（可能为空串），或用户取消 / 非终端时的 `undefined`。
 */
export async function readConfirmLine(prompt: string, streams: MaskedInputStreams = {}): Promise<string | undefined> {
  const input = streams.input ?? process.stdin
  const output = streams.output ?? process.stdout
  if (input.isTTY !== true || typeof input.setRawMode !== 'function') return undefined

  output.write(prompt)
  const previousRaw = input.isRaw === true
  input.setRawMode(true)
  input.resume()
  input.setEncoding('utf8')

  return await new Promise<string | undefined>((resolve) => {
    let buffer = ''
    const finish = (value: string | undefined): void => {
      input.off('data', onData)
      input.setRawMode(previousRaw)
      input.pause()
      output.write('\n')
      resolve(value)
    }
    const onData = (raw: string | Buffer): void => {
      const text = typeof raw === 'string' ? raw : raw.toString('utf8')
      for (const char of text) {
        if (char === '\r' || char === '\n') {
          finish(buffer)
          return
        }
        if (char === '\u0003' || char === '\u0004') {
          finish(undefined)
          return
        }
        if (char === '\u007f' || char === '\b') {
          if (buffer.length > 0) {
            buffer = buffer.slice(0, -1)
            output.write('\b \b')
          }
          continue
        }
        buffer += char
        output.write(char)
      }
    }
    input.on('data', onData)
  })
}

/** 失败事实的最小结构：LlmFailure 与 HarnessError 都满足，避免为格式化引入额外依赖。 */
interface FailureFacts {
  message?: unknown
  code?: unknown
  status?: unknown
}

/**
 * 把 `agent/error` 的失败对象写成一行终端可读的诊断。
 * 只读稳定 code 与消息，不解析堆栈；凭证类错误给出下一步动作。
 * @param error - 驱动层原样透出的失败对象。
 * @param credentialsPath - 当前凭证文件路径（提示里用）。
 * @returns 单行诊断。
 */
export function formatAgentError(error: unknown, credentialsPath: string): string {
  const facts = (error ?? {}) as FailureFacts
  const failure = (facts as { failure?: FailureFacts }).failure ?? facts
  const code = typeof failure.code === 'string' ? failure.code : undefined
  const status = typeof failure.status === 'number' ? failure.status : undefined
  const message = typeof failure.message === 'string'
    ? failure.message
    : error instanceof Error
      ? error.message
      : String(error)

  switch (code) {
    case 'AUTH':
      return `凭证无效（${status ?? '401/403'}）：${message}\n  用 /key 检查掩码；改正：删除 ${credentialsPath} 后重启，或用环境变量覆盖。`
    case 'MISSING_CREDENTIAL':
      return `未配置凭证：${message}`
    case 'RATE_LIMIT':
      return `请求被限流（429）：${message}\n  本轮未完成，可稍后重发。`
    case 'SERVER':
      return `服务端错误（5xx）：${message}\n  本轮未完成，可下一轮重试。`
    case 'TIMEOUT':
      return `请求超时：${message}\n  本轮未完成，可下一轮重试。`
    case 'TRANSPORT':
      return `网络失败：${message}\n  本轮未完成，可下一轮重试。`
    default:
      return `${code === undefined ? '' : `[${code}] `}${message}`
  }
}
