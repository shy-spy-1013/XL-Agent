
import { homedir } from 'node:os'

/** 命令分类结果（任务卡 §7.1）。 */
export type CommandVerdict =
  | { kind: 'ALLOW' }
  | { kind: 'BLOCKED'; rule: string; reason: string }
  | { kind: 'CONFIRM'; rule: string; reason: string }

/** 硬阻断规则 id（审计与测试共用一份词表）。 */
export const HARD_BLOCK_RULES = [
  'rm-rf-root',
  'mkfs',
  'dd-device',
  'fork-bomb',
  'system-power',
  'wrapper-nesting',
] as const

/** 确认门规则 id（高危但可能有正当用途 → 转人授权）。 */
export const CONFIRM_RULES = ['dd-any', 'rm-recursive-top', 'killall', 'sudo', 'xargs-destructive'] as const

export type HardBlockRule = (typeof HARD_BLOCK_RULES)[number]
export type ConfirmRule = (typeof CONFIRM_RULES)[number]

const POWER_COMMANDS = new Set(['shutdown', 'reboot', 'halt', 'poweroff'])
const ESCALATION_COMMANDS = new Set(['sudo', 'doas'])

/** 有 `-c` 内联脚本入口的 shell 解释器。 */
const SHELL_COMMANDS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh'])

/** 单层包装命令（解包后继续跑同一套规则）。 */
const WRAPPER_COMMANDS = new Set([
  'env',
  'command',
  'nohup',
  'nice',
  'time',
  'timeout',
  'stdbuf',
  'exec',
  'xargs',
])

/**
 * 解包深度上限：超过即 fail-closed（BLOCKED）。
 *
 * 正常包装链不会超过两三层；上限定得足够宽以免误伤 `env time nice cmd`，
 * 又足够窄以免构造超长嵌套把递归拖爆。
 */
export const MAX_UNWRAP_DEPTH = 8

export const MAX_SHELL_STEPS = 64

/** 一次 shell 解析 / 分类的预算（由最外层调用创建，递归全程共享）。 */
export interface ShellParseBudget {
  steps: number
  exceeded: boolean
}

export function createShellParseBudget(): ShellParseBudget {
  return { steps: 0, exceeded: false }
}

/** `env NAME=VALUE` / 命令前赋值 `FOO=1` 的环境变量赋值形态。 */
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u

/** 跳过命令前的环境变量赋值（`FOO=1 BAR=2 rm …` 真正的命令是 `rm`）。 */
export function stripLeadingAssignments(argv: readonly string[]): string[] {
  let index = 0
  while (index < argv.length && ENV_ASSIGNMENT.test(argv[index] as string)) index += 1
  return argv.slice(index)
}

/** 裸重定向操作符（目标在下一个 token）：`>`、`2>`、`&>`。 */
const BARE_REDIRECT = /^(?:\d*|&)(?:>>?|<)$/u
/** 自带目标的重定向 token：`2>/dev/null`、`>/tmp/x`、`1>&2`、`&>/tmp/x`。 */
const INLINE_REDIRECT = /^(?:\d*|&)(?:>>?|<)(?:&\d+|&?-|[^\s]+)$/u

/**
 * 跳过命令前置的 I/O 重定向（`> /tmp/x rm -rf /`、`2>/dev/null rm -rf /`、`1>&2 rm …`）。
 *
 * 引擎按 argv 执行、不经 shell，但「把重定向写在命令前面」是常见的整串写法：
 * 不剥离的话 `argv[0]` 会变成 `>` / `2>/dev/null`，真正的命令（`rm`）就被藏到后面，
 * 黑名单与命令动作分类都会被绕过。
 */
export function stripLeadingRedirections(argv: readonly string[]): string[] {
  let index = 0
  while (index < argv.length) {
    const token = argv[index] as string
    if (BARE_REDIRECT.test(token)) {
      // 操作符本身 + 它的目标（没有目标就是空重定向，直接跳过操作符）。
      index += argv[index + 1] === undefined ? 1 : 2
      continue
    }
    if (INLINE_REDIRECT.test(token)) {
      index += 1
      continue
    }
    break
  }
  return argv.slice(index)
}

/** 命令前缀（前置赋值 + 前置重定向，任意顺序）反复剥离到稳定。 */
export function stripCommandPrefix(argv: readonly string[]): string[] {
  let current = argv.slice()
  for (let round = 0; round < 8; round += 1) {
    const next = stripLeadingAssignments(stripLeadingRedirections(current))
    if (next.length === current.length) return next
    current = next
  }
  return current
}

/** fork 炸弹的经典 bash 形态：`:(){ :|:& };:`（允许空格差异）。 */
const FORK_BOMB = /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/u

/** 取命令名（argv[0] 的 basename），兼容 `/bin/rm`、`./mkfs.ext4` 这类写法。 */
function commandName(argv: readonly string[]): string {
  const raw = argv[0] ?? ''
  const slash = raw.lastIndexOf('/')
  return slash === -1 ? raw : raw.slice(slash + 1)
}

/** 短选项簇里是否含某个字母（`-rf` / `-fr` / 分开写的 `-r -f` 都算）。 */
function hasShortFlag(args: readonly string[], letter: string): boolean {
  return args.some((arg) => arg.startsWith('-') && !arg.startsWith('--') && arg.slice(1).includes(letter))
}

function hasLongFlag(args: readonly string[], name: string): boolean {
  return args.some((arg) => arg === `--${name}`)
}

/** 目标参数：排除选项与 `--` 之后仍算目标的写法（`rm -- -rf` 是文件名）。 */
function targetsOf(args: readonly string[]): string[] {
  const separator = args.indexOf('--')
  const optionZone = separator === -1 ? args : args.slice(0, separator)
  const tail = separator === -1 ? [] : args.slice(separator + 1)
  return [...optionZone.filter((arg) => !arg.startsWith('-') || arg === '-'), ...tail]
}

const ROOT_FORMS = new Set(['/', '/*', '~', '~/', '~/*', '$HOME', '$HOME/', '$HOME/*', '${HOME}', '${HOME}/', '${HOME}/*'])

/** 根 / 家形态（rm -rf 的灾难目标）。 */
function isRootOrHome(target: string, homeDir: string | undefined): boolean {
  if (ROOT_FORMS.has(target)) return true
  if (homeDir === undefined || homeDir.length === 0) return false
  const normalized = target.endsWith('/') && target.length > 1 ? target.slice(0, -1) : target
  return normalized === homeDir || normalized === `${homeDir}/*`
}

/**
 * `/` 或 `~` 的**直系子项**（`/usr`、`/Users`、`~/Documents`）：
 * 递归删除会把整个系统目录 / 用户目录带走，属于确认门形态（非硬阻断）。
 */
function isDirectChildOfRootOrHome(target: string, homeDir: string | undefined): boolean {
  const normalized = target.endsWith('/') && target.length > 1 ? target.slice(0, -1) : target
  if (normalized === '/' || normalized.length === 0) return false
  if (/^\/[^/]+\*?$/u.test(normalized)) {
    // /usr、/Users、/usr/* 都是「/ 的直系」；/usr/local 不算。
    const trimmed = normalized.endsWith('/*') ? normalized.slice(0, -2) : normalized
    return /^\/[^/]+$/u.test(trimmed)
  }
  if (homeDir === undefined || homeDir.length === 0) return false
  if (!normalized.startsWith(`${homeDir}/`)) return false
  const rest = normalized.slice(homeDir.length + 1)
  const trimmed = rest.endsWith('/*') ? rest.slice(0, -2) : rest
  return trimmed.length > 0 && !trimmed.includes('/')
}

/** 更严者胜：BLOCKED > CONFIRM > ALLOW。 */
function mergeVerdicts(verdicts: readonly CommandVerdict[]): CommandVerdict {
  for (const verdict of verdicts) if (verdict.kind === 'BLOCKED') return verdict
  for (const verdict of verdicts) if (verdict.kind === 'CONFIRM') return verdict
  return { kind: 'ALLOW' }
}

function nestingBlocked(depth: number): CommandVerdict {
  return {
    kind: 'BLOCKED',
    rule: 'wrapper-nesting',
    reason: `包装命令 / shell 脚本嵌套超过 ${MAX_UNWRAP_DEPTH} 层：无法静态证明安全，按硬阻断处理`,
  }
}

// ───────────────────────── shell 词法 / 复合命令拆分 ─────────────────────────

/** 从 `start`（已越过 `$(`）找到匹配的 `)`，返回内部字符串与结束下标（越界返回 null）。 */
function readCommandSubstitution(text: string, start: number): { inner: string; end: number } | null {
  let depth = 1
  let quote: "'" | '"' | null = null
  let index = start
  while (index < text.length) {
    const char = text[index] as string
    if (quote === "'") {
      if (char === "'") quote = null
      index += 1
      continue
    }
    if (quote === '"') {
      if (char === '\\') {
        index += 2
        continue
      }
      if (char === '"') quote = null
      index += 1
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      index += 1
      continue
    }
    if (char === '\\') {
      index += 2
      continue
    }
    if (char === '(') {
      depth += 1
      index += 1
      continue
    }
    if (char === ')') {
      depth -= 1
      if (depth === 0) return { inner: text.slice(start, index), end: index + 1 }
      index += 1
      continue
    }
    index += 1
  }
  return null
}

/**
 * 把一段 shell 脚本拆成「词法 token 序列」组成的复合命令（best-effort，安全方向）。
 *
 * - 顶层 `;` / `&&` / `||` / `|` / `&` / 换行 = 命令分隔；
 * - 单 / 双引号与反斜杠按 shell 习惯去壳（双引号内仍识别 `$(...)` / 反引号）；
 * - `$(...)` / 反引号子命令递归拆出来，作为独立命令一起返回；
 * - 重定向符号本身不是命令，直接丢弃（`rm -rf / > /dev/null` 仍会看到 `/`）。
 *
 * 解析不了的部分宁可少拆（返回原 token），也不要伪造一个安全结论。
 */
/** 从 `>` / `<` 位置跳过整段重定向（操作符 + 目标），返回下一个待扫描下标。 */
function skipRedirection(
  script: string,
  index: number,
  onSubstitution: (inner: string) => void = () => {},
): number {
  let cursor = index + 1
  if (script[cursor] === '>') cursor += 1
  // `>&2` / `>&-`：fd 复制 / 关闭，目标就是 fd 本身。
  if (script[cursor] === '&') {
    cursor += 1
    while (cursor < script.length && /[0-9-]/u.test(script[cursor] as string)) cursor += 1
    return cursor
  }
  while (cursor < script.length && (script[cursor] === ' ' || script[cursor] === '\t')) cursor += 1
  if (cursor >= script.length) return cursor
  const quote = script[cursor] as string
  if (quote === "'") {
    // 单引号内没有命令替换（POSIX），整段跳过。
    cursor += 1
    while (cursor < script.length && script[cursor] !== quote) cursor += 1
    return Math.min(cursor + 1, script.length)
  }
  if (quote === '"') {
    const contentStart = cursor + 1
    cursor += 1
    while (cursor < script.length && script[cursor] !== quote) {
      if (script[cursor] === '\\' && cursor + 1 < script.length) {
        cursor += 2
        continue
      }
      if (script[cursor] === '$' && script[cursor + 1] === '(') {
        const substitution = readCommandSubstitution(script, cursor + 2)
        if (substitution !== null) {
          cursor = substitution.end
          continue
        }
      }
      if (script[cursor] === '`') {
        const end = script.indexOf('`', cursor + 1)
        if (end > cursor) {
          cursor = end + 1
          continue
        }
      }
      cursor += 1
    }
    scanSubstitutions(script.slice(contentStart, cursor), onSubstitution)
    return Math.min(cursor + 1, script.length)
  }
  while (cursor < script.length && !/[\s;|&<>]/u.test(script[cursor] as string)) {
    if (script[cursor] === '\\') {
      cursor += 2
      continue
    }
    // 未加引号的目标里同样可能有命令替换：`> $(rm -rf /) echo hi`。
    if (script[cursor] === '$' && script[cursor + 1] === '(') {
      const substitution = readCommandSubstitution(script, cursor + 2)
      if (substitution !== null) {
        onSubstitution(substitution.inner)
        cursor = substitution.end
        continue
      }
    }
    if (script[cursor] === '`') {
      const end = script.indexOf('`', cursor + 1)
      if (end > cursor) {
        onSubstitution(script.slice(cursor + 1, end))
        cursor = end + 1
        continue
      }
    }
    cursor += 1
  }
  return cursor
}

/** 扫一段文本里的 `$(...)` / 反引号子脚本（转义符不当作命令替换起始）。 */
function scanSubstitutions(text: string, onSubstitution: (inner: string) => void): void {
  let index = 0
  while (index < text.length) {
    const char = text[index] as string
    if (char === '\\') {
      index += 2
      continue
    }
    if (char === '$' && text[index + 1] === '(') {
      const substitution = readCommandSubstitution(text, index + 2)
      if (substitution !== null) {
        onSubstitution(substitution.inner)
        index = substitution.end
        continue
      }
    }
    if (char === '`') {
      const end = text.indexOf('`', index + 1)
      if (end > index) {
        onSubstitution(text.slice(index + 1, end))
        index = end + 1
        continue
      }
    }
    index += 1
  }
}

export function splitShellCommands(
  script: string,
  depth = 0,
  budget: ShellParseBudget = createShellParseBudget(),
): string[][] {
  if (depth > MAX_UNWRAP_DEPTH) {
    budget.exceeded = true
    return []
  }
  const commands: string[][] = []
  let tokens: string[] = []
  let token = ''
  let inToken = false
  let quote: "'" | '"' | null = null

  const finishToken = (): void => {
    if (!inToken) return
    tokens.push(token)
    token = ''
    inToken = false
  }
  const finishCommand = (): void => {
    finishToken()
    if (tokens.length > 0) {
      commands.push(tokens)
      budget.steps += 1
      if (budget.steps > MAX_SHELL_STEPS) budget.exceeded = true
    }
    tokens = []
  }
  const appendSubstitution = (inner: string): void => {
    finishToken()
    for (const nested of splitShellCommands(inner, depth + 1, budget)) {
      commands.push(nested)
      if (budget.exceeded) return
    }
  }

  let index = 0
  while (index < script.length) {
    // 步数预算超限：立即中止解析（fail-closed 由调用方判定），绝不继续把剩余脚本拆完。
    if (budget.exceeded) return commands
    const char = script[index] as string
    if (quote === "'") {
      if (char === "'") quote = null
      else {
        token += char
        inToken = true
      }
      index += 1
      continue
    }
    if (quote === '"') {
      // 双引号内的反斜杠换行同样是续行（POSIX shell）：不能把换行塞进 token。
      if (char === '\\' && (script[index + 1] === '\n' || (script[index + 1] === '\r' && script[index + 2] === '\n'))) {
        index += script[index + 1] === '\r' ? 3 : 2
        continue
      }
      if (char === '\\' && index + 1 < script.length) {
        token += script[index + 1] as string
        inToken = true
        index += 2
        continue
      }
      if (char === '"') {
        quote = null
        index += 1
        continue
      }
      if (char === '$' && script[index + 1] === '(') {
        const substitution = readCommandSubstitution(script, index + 2)
        if (substitution !== null) {
          appendSubstitution(substitution.inner)
          index = substitution.end
          continue
        }
      }
      if (char === '`') {
        const end = script.indexOf('`', index + 1)
        if (end > index) {
          appendSubstitution(script.slice(index + 1, end))
          index = end + 1
          continue
        }
      }
      token += char
      inToken = true
      index += 1
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      inToken = true
      index += 1
      continue
    }
    if (char === '\\' && (script[index + 1] === '\n' || (script[index + 1] === '\r' && script[index + 2] === '\n'))) {
      // 续行符 `\` + 换行：直接吞掉，命令拼成一行（`rm -rf \` 换行 `/` → `rm -rf /`）。
      index += script[index + 1] === '\r' ? 3 : 2
      continue
    }
    if (char === '\\' && index + 1 < script.length) {
      token += script[index + 1] as string
      inToken = true
      index += 2
      continue
    }
    if (char === '$' && script[index + 1] === '(') {
      const substitution = readCommandSubstitution(script, index + 2)
      if (substitution !== null) {
        appendSubstitution(substitution.inner)
        index = substitution.end
        continue
      }
    }
    if (char === '`') {
      const end = script.indexOf('`', index + 1)
      if (end > index) {
        appendSubstitution(script.slice(index + 1, end))
        index = end + 1
        continue
      }
    }
    if (char === ';' || char === '\n' || char === '\r' || char === '|' || char === '&') {
      finishCommand()
      index += 1
      // `&&` / `||` 的第二个字符一起吃掉。
      if ((char === '&' || char === '|') && script[index] === char) index += 1
      continue
    }
    /**
     * 子壳括号 `( … )` 不是命令名的一部分：`(rm -rf /)` / `(cd x; rm -rf /)` 必须
     * 露出里面的命令。`$(` 已在上面单独处理，这里的括号只会出现在分组/子壳位置。
     */
    if (char === '(' || char === ')') {
      finishCommand()
      index += 1
      continue
    }
    if (char === ' ' || char === '\t') {
      finishToken()
      index += 1
      continue
    }
    if (char === '>' || char === '<') {
      /**
       * 重定向符号不是命令，它的目标也不是命令参数（`> /tmp/x rm -rf /` 的真实命令是 `rm`）。
       * `2>` / `&>` 的 fd 前缀 token（纯数字 / `&`）一并丢掉，绝不把 `2` 当成命令名。
       */
      if (inToken && /^(?:\d+|&)$/u.test(token)) {
        token = ''
        inToken = false
      } else {
        finishToken()
      }
      index = skipRedirection(script, index, (inner) => appendSubstitution(inner))
      continue
    }
    token += char
    inToken = true
    index += 1
  }
  finishCommand()
  return commands
}

/** shell 脚本里是否有**未加引号**的写重定向（`>` / `>>`）。 */
export function shellScriptWritesFile(script: string): boolean {
  let quote: "'" | '"' | null = null
  for (let index = 0; index < script.length; index += 1) {
    const char = script[index] as string
    if (quote === "'") {
      if (char === "'") quote = null
      continue
    }
    if (quote === '"') {
      if (char === '\\') {
        index += 1
        continue
      }
      if (char === '"') quote = null
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      continue
    }
    if (char === '\\') {
      index += 1
      continue
    }
    if (char === '>') return true
  }
  return false
}

/**
 * 找 shell 解释器的 `-c` 内联脚本（`-c` / `-lc` / `-ic` / `-ec` 等组合短选项）。
 *
 * 找不到（例如 `sh script.sh` / 纯交互 shell）返回 null：脚本文件内容不在 argv 里，
 * 本模块不假装能检查。
 */
export function shellScriptOf(args: readonly string[]): string | null {
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index] as string
    if (token === '--') return null
    if (token.startsWith('-') && token !== '-') {
      if (token.startsWith('--')) continue
      // `-o errexit` / `-O extglob` 的选项值不是脚本。
      if (token === '-o' || token === '-O') {
        index += 1
        continue
      }
      if (token.slice(1).includes('c')) return args[index + 1] ?? ''
      continue
    }
    // 第一个非选项参数是脚本文件路径（没有内联脚本）。
    return null
  }
  return null
}

// ───────────────────────── 包装命令解包 ─────────────────────────

/**
 * `env` 解包：跳过选项 / 赋值；`-S` 先按 shell 词法拆分再返回多个候选命令。
 *
 * `--` 只结束**选项**扫描，不结束赋值扫描：POSIX / GNU / BSD 的
 * `env -- FOO=1 rm -rf /` 仍把 `FOO=1` 当环境变量，真正的命令是 `rm`。
 */
function unwrapEnv(
  args: readonly string[],
  budget: ShellParseBudget = createShellParseBudget(),
): string[][] | null {
  let index = 0
  let noMoreOptions = false
  const splitString = (value: string, rest: readonly string[]): string[][] => {
    // `env -S` 拆出来的子命令与主流程**共享同一份 64 步预算**（防指数膨胀）。
    const commands = splitShellCommands(value, 0, budget)
    if (commands.length === 0) return rest.length === 0 ? [] : [[...rest]]
    if (rest.length > 0) {
      const last = commands[commands.length - 1] as string[]
      commands[commands.length - 1] = [...last, ...rest]
    }
    return commands
  }
  while (index < args.length) {
    const token = args[index] as string
    if (!noMoreOptions) {
      if (token === '--') {
        noMoreOptions = true
        index += 1
        continue
      }
      if (token === '-S' || token === '--split-string') {
        const value = args[index + 1]
        if (value === undefined) return null
        return splitString(value, args.slice(index + 2))
      }
      // `env -S'rm -rf ~'` 的贴值形态。
      if (token.startsWith('-S') && token.length > 2 && !token.startsWith('--')) {
        return splitString(token.slice(2), args.slice(index + 1))
      }
      if (token.startsWith('--split-string=')) return splitString(token.slice('--split-string='.length), args.slice(index + 1))
      if (token === '-u' || token === '-C' || token === '-P' || token === '--unset' || token === '--chdir' || token === '--path') {
        index += 2
        continue
      }
      if (/^-[uCP].+/u.test(token) && !token.startsWith('--')) {
        index += 1
        continue
      }
      if (token.startsWith('--unset=') || token.startsWith('--chdir=') || token.startsWith('--path=')) {
        index += 1
        continue
      }
      if (
        token === '-i' || token === '-0' || token === '-v'
        || token === '--ignore-environment' || token === '--null' || token === '--debug' || token === '--verbose'
      ) {
        index += 1
        continue
      }
      // 其它未知选项按「无值开关」跳过（多跳过不会放过真正的命令）。
      if (token.startsWith('-') && token !== '-') {
        index += 1
        continue
      }
    }
    // 赋值在 `--` 之后仍然成立（`env -- FOO=1 rm …`）。
    if (ENV_ASSIGNMENT.test(token)) {
      index += 1
      continue
    }
    break
  }
  return index < args.length ? [args.slice(index)] : null
}

/** 跳过前导选项（含带值选项），返回剩余命令。 */
function skipLeadingOptions(args: readonly string[], valueOptions: ReadonlySet<string>): string[] {
  let index = 0
  while (index < args.length) {
    const token = args[index] as string
    if (token === '--') {
      index += 1
      break
    }
    if (!token.startsWith('-') || token === '-') break
    if (token.startsWith('--')) {
      const eq = token.indexOf('=')
      if (eq > 0) {
        index += 1
        continue
      }
      if (valueOptions.has(token)) index += 2
      else index += 1
      continue
    }
    // 贴值短选项（`-n10` / `-aNAME`）不消费下一个 token。
    if (token.length > 2) {
      index += 1
      continue
    }
    if (valueOptions.has(token)) index += 2
    else index += 1
  }
  return args.slice(index)
}

const TIMEOUT_VALUE_OPTIONS = new Set(['-s', '-k', '--signal', '--kill-after'])
const STDBUF_VALUE_OPTIONS = new Set(['-i', '-o', '-e', '--input', '--output', '--error'])
const XARGS_VALUE_OPTIONS = new Set([
  '-I', '-n', '-P', '-L', '-s', '-E', '-d', '--arg-file', '--delimiter',
  '--max-args', '--max-procs', '--max-lines', '--max-chars', '--eof', '--replace',
  '--process-slot-var',
])

/**
 * 解包一层包装命令，返回**候选 argv 列表**（`env -S` 可能拆成多条）。
 * 返回 null 表示「包装器后面没有命令」（如裸 `env`）——不是危险命令。
 */
function unwrapWrapper(
  name: string,
  args: readonly string[],
  budget: ShellParseBudget = createShellParseBudget(),
): string[][] | null {
  switch (name) {
    case 'env':
      return unwrapEnv(args, budget)
    case 'command':
      return [skipLeadingOptions(args, new Set())].filter((argv) => argv.length > 0)
    case 'nohup':
      return [skipLeadingOptions(args, new Set())].filter((argv) => argv.length > 0)
    case 'nice': {
      let index = 0
      while (index < args.length) {
        const token = args[index] as string
        if (token === '--') {
          index += 1
          break
        }
        if (token === '-n' || token === '--adjustment') {
          index += 2
          continue
        }
        if (token.startsWith('--adjustment=') || /^-\d+$/u.test(token)) {
          index += 1
          continue
        }
        if (token.startsWith('-')) {
          index += 1
          continue
        }
        break
      }
      return index < args.length ? [args.slice(index)] : null
    }
    case 'time':
      return [skipLeadingOptions(args, new Set())].filter((argv) => argv.length > 0)
    case 'stdbuf':
      return [skipLeadingOptions(args, STDBUF_VALUE_OPTIONS)].filter((argv) => argv.length > 0)
    case 'timeout': {
      const rest = skipLeadingOptions(args, TIMEOUT_VALUE_OPTIONS)
      // 第一个位置参数是时长，其后才是真正命令。
      return rest.length > 1 ? [rest.slice(1)] : null
    }
    case 'exec': {
      // `exec -a name cmd` / `-c` / `-l`：跳过选项，不把 `-a` 的值当命令。
      const rest = skipLeadingOptions(args, new Set(['-a']))
      return rest.length > 0 ? [rest] : null
    }
    case 'xargs':
      return [skipLeadingOptions(args, XARGS_VALUE_OPTIONS)].filter((argv) => argv.length > 0)
    default:
      return null
  }
}

/** `sudo` / `doas` 的带值选项（解包内层命令用；内层是灾难命令时升级为硬阻断）。 */
const SUDO_VALUE_OPTIONS = new Set([
  '-u', '-g', '-p', '-C', '-D', '-h', '-r', '-t', '-U', '-T', '-R',
  '--user', '--group', '--prompt', '--close-from', '--chdir', '--host', '--role', '--type', '--command-timeout',
])

/**
 * `xargs` 目标命令里「参数来自 stdin、无法静态确认最终目标」的高危动作。
 */
const XARGS_DESTRUCTIVE_COMMANDS = new Set([
  'rm',
  'rmdir',
  'shred',
  'unlink',
  'sh',
  'bash',
  'zsh',
  'dash',
  'ksh',
  'sudo',
  'doas',
  'dd',
])

/**
 * 穿透包装器找到 `xargs` 的真正目标命令（`xargs env nohup rm …` → `rm`）。
 *
 * 只看第一层会把 `env` / `nohup` 当成目标，从而漏掉「高危删除路径在 stdin 里」的确认门。
 */
function reachesDestructiveTarget(argv: readonly string[], depth = 0): boolean {
  if (depth > MAX_UNWRAP_DEPTH) return true
  const effective = stripCommandPrefix(argv)
  if (effective.length === 0) return false
  const name = commandName(effective)
  if (XARGS_DESTRUCTIVE_COMMANDS.has(name)) return true
  if (!WRAPPER_COMMANDS.has(name)) return false
  const inner = unwrapWrapper(name, effective.slice(1))
  if (inner === null) return false
  return inner.some((candidate) => reachesDestructiveTarget(candidate, depth + 1))
}

/**
 * 解包任意包装命令（供命令身份层复用同一套口径）。
 * 返回 null 表示「不是包装命令」；返回 [] 表示包装器后面没有命令。
 */
export function unwrapWrapperCommand(
  argv: readonly string[],
  budget: ShellParseBudget = createShellParseBudget(),
): string[][] | null {
  const name = commandName(argv)
  if (!WRAPPER_COMMANDS.has(name)) return null
  return unwrapWrapper(name, argv.slice(1), budget)
}

/**
 * 分类一条命令（任务卡 §7.1 / D2）。
 *
 * 判定顺序：空命令 → 命令前赋值剥离 → fork 炸弹 → shell `-c` 脚本拆分 →
 * 包装命令递归 → 硬阻断 → 确认门 → 放行。重叠时取更严的一档（`mkfs` 既是硬阻断类别，
 * 也常被写成 `dd` 的替代，先命中就返回 BLOCKED）。
 */
export function classifyCommand(
  argv: readonly string[],
  options: { homeDir?: string } = {},
  depth = 0,
  budget: ShellParseBudget = createShellParseBudget(),
): CommandVerdict {
  if (argv.length === 0) {
    return { kind: 'BLOCKED', rule: 'empty-command', reason: '空命令：没有可执行的 argv[0]' }
  }
  if (depth > MAX_UNWRAP_DEPTH) return nestingBlocked(depth)
  budget.steps += 1
  if (budget.steps > MAX_SHELL_STEPS) return nestingBlocked(depth)
  // `FOO=1 BAR=2 rm -rf /`：命令前的环境变量赋值不是命令名；`> /tmp/x rm -rf /`
  // 的 I/O 重定向操作符与目标也不是命令名。
  const effective = stripCommandPrefix(argv)
  if (effective.length === 0) return { kind: 'ALLOW' }
  const name = commandName(effective)
  const args = effective.slice(1)
  const joined = effective.join(' ')
  const homeDir = options.homeDir ?? homedir()

  if (FORK_BOMB.test(joined)) {
    return { kind: 'BLOCKED', rule: 'fork-bomb', reason: 'fork 炸弹会耗尽进程表拖垮整机，无授权放行路径' }
  }

  // shell `-c` 内联脚本：拆分复合命令后逐段复检（`sh -c "rm -rf ~"` / `bash -lc "true && rm -rf /"`）。
  if (SHELL_COMMANDS.has(name)) {
    const script = shellScriptOf(args)
    if (script === null) return { kind: 'ALLOW' }
    if (FORK_BOMB.test(script)) {
      return { kind: 'BLOCKED', rule: 'fork-bomb', reason: 'fork 炸弹会耗尽进程表拖垮整机，无授权放行路径' }
    }
    if (script.trim().length === 0) return { kind: 'ALLOW' }
    const commands = splitShellCommands(script, 0, budget)
    if (budget.exceeded) return nestingBlocked(depth)
    if (commands.length === 0) return { kind: 'ALLOW' }
    return mergeVerdicts(commands.map((command) => classifyCommand(command, options, depth + 1, budget)))
  }

  /**
   * `xargs` 的目标命令从 stdin 动态接收参数，最终路径不可见：
   * 固定 argv 已命中灾难规则 → BLOCKED；目标是高危删除 / 提权 / shell → 至少 CONFIRM，
   * 绝不因为「固定 argv 里没看到 `/`」静默 ALLOW（`xargs rm -rf` 的路径在 stdin 里）。
   */
  if (name === 'xargs') {
    const candidates = unwrapWrapper('xargs', args, budget)
    if (budget.exceeded) return nestingBlocked(depth)
    if (candidates === null || candidates.length === 0) return { kind: 'ALLOW' }
    const merged = mergeVerdicts(candidates.map((candidate) => classifyCommand(candidate, options, depth + 1, budget)))
    if (merged.kind === 'BLOCKED') return merged
    for (const candidate of candidates) {
      // `xargs env rm …` / `xargs nohup rm …`：包装器不是真正的目标，继续解包到实际命令。
      if (reachesDestructiveTarget(candidate)) {
        return {
          kind: 'CONFIRM',
          rule: 'xargs-destructive',
          reason: 'xargs 把目标参数放在 stdin 里，无法静态确认最终路径：执行前需授权',
        }
      }
    }
    return merged
  }

  // 包装命令：有界递归解包后再跑同一套规则。
  if (WRAPPER_COMMANDS.has(name)) {
    const candidates = unwrapWrapper(name, args, budget)
    if (budget.exceeded) return nestingBlocked(depth)
    if (candidates === null || candidates.length === 0) return { kind: 'ALLOW' }
    return mergeVerdicts(candidates.map((candidate) => classifyCommand(candidate, options, depth + 1, budget)))
  }

  // 提权：内层是硬阻断命令时直接 BLOCKED（`sudo rm -rf /` / `env sh -c "sudo shutdown"`）。
  // 内层只是普通命令时保持既有确认门语义（`sudo ls` → CONFIRM）。
  if (ESCALATION_COMMANDS.has(name)) {
    const inner = skipLeadingOptions(args, SUDO_VALUE_OPTIONS)
    if (inner.length > 0) {
      const innerVerdict = classifyCommand(inner, options, depth + 1, budget)
      if (innerVerdict.kind === 'BLOCKED') return innerVerdict
    }
    return { kind: 'CONFIRM', rule: 'sudo', reason: `${name} 是提权请求：引擎不自动提权，需用户显式授权` }
  }

  if (name === 'mkfs' || name.startsWith('mkfs.')) {
    return { kind: 'BLOCKED', rule: 'mkfs', reason: `格式化文件系统（${name}）会清空目标设备，无授权放行路径` }
  }

  if (name === 'dd') {
    const deviceTarget = args.find((arg) => /^of=\/dev\//iu.test(arg))
    if (deviceTarget !== undefined) {
      return {
        kind: 'BLOCKED',
        rule: 'dd-device',
        reason: `dd 直接写块设备（${deviceTarget}）会覆盖分区 / 磁盘，无授权放行路径`,
      }
    }
    return { kind: 'CONFIRM', rule: 'dd-any', reason: 'dd 是底层读写工具：写错目标即不可逆，执行前需授权' }
  }

  if (POWER_COMMANDS.has(name)) {
    return { kind: 'BLOCKED', rule: 'system-power', reason: `${name} 会中断整机（其它任务与用户工作一并丢失），无授权放行路径` }
  }

  if (name === 'rm') {
    const recursive = hasShortFlag(args, 'r') || hasShortFlag(args, 'R') || hasLongFlag(args, 'recursive')
    const force = hasShortFlag(args, 'f') || hasLongFlag(args, 'force')
    const targets = targetsOf(args)
    if (recursive && force && targets.some((target) => isRootOrHome(target, homeDir))) {
      return {
        kind: 'BLOCKED',
        rule: 'rm-rf-root',
        reason: `rm -rf 指向根目录或家目录（${targets.join(' ')}）：递归删除不可逆，无授权放行路径`,
      }
    }
    // 同样是根 / 家形态、只是没带 -f：灾难目标不变，退到确认门（不硬阻断是给「误带 -r」留活口）。
    if (recursive && targets.some((target) => isRootOrHome(target, homeDir) || isDirectChildOfRootOrHome(target, homeDir))) {
      return {
        kind: 'CONFIRM',
        rule: 'rm-recursive-top',
        reason: `递归删除 / 或 ~ 的直系目录（${targets.join(' ')}）：影响面按目录层级放大，执行前需授权`,
      }
    }
  }

  if (name === 'killall') {
    return { kind: 'CONFIRM', rule: 'killall', reason: 'killall 按名字杀进程：可能命中用户其它程序，执行前需授权' }
  }

  return { kind: 'ALLOW' }
}
