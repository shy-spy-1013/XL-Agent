import { homedir } from 'node:os'
import { dirname, posix } from 'node:path'
import type { AutonomyPolicyId } from './authorization.ts'

/**
 * Seatbelt（sandbox-exec）profile 生成：**纯函数**，只产出 SBPL 文本，不执行、不落盘。
 *
 * 为什么是「允许默认 + 定向拒绝」而不是「全拒绝 + 白名单」：
 * 本机实测（macOS 26.6.2 / arm64）空 profile 连 `process-exec` 都拒（exit 71）；
 * 而「deny default + 只白名单系统目录」会让 dyld 找不到共享缓存 / 祖先目录元数据，
 * 启动任何二进制都直接 SIGABRT（exit 134）——连 `/bin/echo` 都起不来。
 * 可执行的口径因此是：**默认放行 + 家目录与敏感目录拒读 + 写只留工作区**（任务卡 A2 的工程化落地）。
 *
 * 「敏感目录」= {@link DEFAULT_READ_DENY_PATHS}（二轮修正 M3，审查实测的泄漏面）：
 * `/Volumes`（外接盘 / Time Machine 卷里通常有整个家目录副本）、`/private/var`、`/private/tmp`、
 * `macOS shared directory`、`/Library`（第三方应用常把 refresh token 放 Application Support / Preferences）。
 * 这些 deny 写在 allow 之前：Seatbelt 后写者生效，所以「工作区恰好落在被 deny 的子树里」
 * 仍会被后面的工作区 allow 重新放行（executor.test.ts 的真实用例覆盖），
 * 一次性授权放开的路径（grantedReadPaths / grantedWritePaths）同理。
 * 祖先目录只放行**元数据**（getcwd / stat 需要），不放行目录内容——否则工作区落在
 * `/private/var/folders` 时，祖先 `/private/var` 的 literal 会把整个 `/private/var` 重新打开枚举。
 *
 * 实测依据（本地 macOS 26.6.2 / arm64 / Node v25.8.2）：这组 deny 下 node 照常启动、
 * `/etc/hosts` 照常可读、`$HOME` 与五条 deny 路径读/枚举都是 EPERM、工作区（在
 * `/private/var/folders/...` 里也一样）读写正常、`/bin/sh` 包装层正常。
 * `/Library` 整体 deny 未破坏 dyld（共享缓存在 `/System/Library`），故按整体 deny 落地。
 * 唯一例外是 `/private/var/select`（壳选择符号链接目录，见下），否则 bash 每次启动都会
 * 往 stderr 写一行错误。代价：`~/.npmrc` 这类家目录文件仍在拒绝面内（家目录 deny 的既有代价）。
 *
 * profile 里的路径**必须是 realpath 后的绝对路径**（任务卡 D4）：
 * 否则工作区内的软链接可以在 profile 层把授权面指向工作区外。
 */

/** 路径边界：工作区根 + 登记过的项目目录（任务卡 §7.2）。 */
export interface PathBoundary {
  workspaceRoots: string[]
  projectDirs: string[]
}

export interface SandboxedProfile {
  /** SBPL 文本；`fullAccess=true` 时为空串（不经 sandbox-exec）。 */
  sbpl: string
  /** true = 不包 sandbox-exec（FULL_ACCESS，任务卡 A5）。 */
  fullAccess: boolean
}

/**
 * 默认 profile 追加的**读拒绝**子路径（二轮修正 M3；任务卡 A2「系统只读区白名单」口径收窄）。
 *
 * 每一条都是审查实测过的泄漏面：外接盘 / 备份卷（`/Volumes`，备份卷常含整个家目录副本）、
 * 其它进程的临时目录与系统库（`/private/var`、`/private/tmp`）、跨用户共享目录
 * （`macOS shared directory`）、第三方应用数据（`/Library`，含 Application Support / Preferences）。
 *
 * 这是「允许默认 + 定向拒绝」的加固，不是白名单重写：deny 在前、工作区与授权放行在后，
 * 被 deny 的子树里如果恰好是工作区或用户明确授权过的路径，仍会重新放行。
 */
export const DEFAULT_READ_DENY_PATHS = [
  '/Volumes',
  '/private/var',
  '/private/tmp',
  posix.join('/Users', 'Shared'),
  '/Library',
] as const

/**
 * 唯一从 {@link DEFAULT_READ_DENY_PATHS} 里单独放行的路径：壳选择符号链接目录。
 * 不是用户数据，但 bash 启动要读它；不放行会让每条命令的 stderr 多一行错误（实测）。
 */
const SHELL_SELECT_DIR = '/private/var/select'

export interface SeatbeltOptions {
  /** 家目录（默认 os.homedir()；测试显式传入，避免依赖运行环境）。 */
  homeDir?: string
  /** Node 解释器所在目录（默认取 process.execPath 的 dirname）。 */
  nodeDirs?: readonly string[]
  /** 一次性授权放开的**读**路径（D8：确认后按范围放宽，仅本次执行）。 */
  grantedReadPaths?: readonly string[]
  /** 一次性授权放开的**写**路径（同上；`execute` 授权按写范围处理）。 */
  grantedWritePaths?: readonly string[]
  /** 覆盖默认的读拒绝清单（传 `[]` 关掉；测试与未来口径调整用）。 */
  readDenyPaths?: readonly string[]
  allowedReadExecPaths?: readonly string[]
  engineReadPaths?: readonly string[]
}

/**
 * SBPL 字符串字面量转义（路径里可能出现引号 / 反斜杠 / 控制字符）。
 *
 * 控制字符必须转义或丢弃（二轮修正 M5-3）：路径里的换行会被原样写进 profile 文本，
 * 把一行谓词变成两行——P10 实测当前不构成提权（授权资源带换行仍被拒），
 * 但「文本护栏不能因为路径内容而改变 profile 结构」是纵深防御的底线。
 * `\n \r \t` 用反斜杠转义；其余控制字符（含 NUL）直接丢弃——真出现这种路径会变成
 * 「拒得更多」（fail-closed），不会放大权限。
 */
function quote(value: string): string {
  const escaped = value
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\r')
    .replaceAll('\t', '\\t')
    .replace(/[\u0000-\u001f\u007f]/gu, '')
  return `"${escaped}"`
}

/** 祖先目录字面量：家目录被拒绝后，仍要允许「穿过」工作区的祖先目录（getcwd / stat 需要）。 */
function ancestorLiterals(path: string): string[] {
  const parts = path.split('/').filter((part) => part.length > 0)
  const result: string[] = []
  let current = ''
  for (let index = 0; index < parts.length; index += 1) {
    current += `/${parts[index]}`
    // 最后一段是路径本身（已用 subpath 覆盖），祖先只要到父级。
    if (index < parts.length - 1) result.push(current)
  }
  return result
}

function defaultNodeDirs(): string[] {
  return [dirname(process.execPath)]
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))]
}

/**
 * 生成某预设 + 边界的 SBPL profile（任务卡 §7.2 / D3 / A2 / A3 / A5）。
 *
 * - SUPERVISED / AUTONOMOUS：同一份文件边界（差异在授权裁决层）；
 * - ASSISTED：同上，但网络 deny（A3 二值化）；
 * - FULL_ACCESS：`{ fullAccess: true }`，不包 sandbox-exec（黑名单 / 超时 / 限额 / 审计照常）。
 */
export function buildSeatbeltProfile(
  policy: AutonomyPolicyId,
  boundary: PathBoundary,
  options: SeatbeltOptions = {},
): SandboxedProfile {
  if (policy === 'FULL_ACCESS') return { sbpl: '', fullAccess: true }

  const home = options.homeDir ?? homedir()
  const nodeDirs = options.nodeDirs === undefined ? defaultNodeDirs() : [...options.nodeDirs]
  const readDenies = unique([...(options.readDenyPaths ?? DEFAULT_READ_DENY_PATHS)])
  const roots = unique([...boundary.workspaceRoots, ...boundary.projectDirs])
  const grantedReads = unique([...(options.grantedReadPaths ?? [])])
  const grantedWrites = unique([...(options.grantedWritePaths ?? [])])
  const readExec = unique([...(options.allowedReadExecPaths ?? [])])
  const engineReads = unique([...(options.engineReadPaths ?? [])])
  // 写放行目录同时纳入读放行：能写的地方一般也要能读回（校验 / 回滚）。
  const readPaths = unique([...roots, ...nodeDirs, ...grantedReads, ...grantedWrites, ...engineReads])
  const writePaths = unique([...roots, ...grantedWrites])

  const lines: string[] = ['(version 1)', '(allow default)']

  // 家目录拒读：Keychain / 凭证 / 私人文件不因「引擎能读文件」而暴露。
  if (home.length > 0 && home !== '/') {
    lines.push(`(deny file-read* (subpath ${quote(home)}))`)
  }

  // 敏感目录拒读（M3）：/Volumes、/private/var、/private/tmp、macOS shared directory、/Library。
  // 顺序关键：deny 在 allow 之前；工作区 / 一次性授权路径若落在其中，仍被后面的 allow 覆盖。
  if (readDenies.length > 0) {
    const clauses = readDenies.map((path) => `(subpath ${quote(path)})`)
    lines.push(`(deny file-read*\n  ${clauses.join('\n  ')})`)
    // 例外：/private/var/select 只有「sh / csh / zsh 之类的壳选择符号链接」，没有任何用户数据。
    // /bin/sh 是 bash，启动时会读它来判断 POSIX 模式；deny 掉会让**每条命令**都往 stderr
    // 写一行 `Error opening /private/var/select/sh`（实测不阻断执行，但噪声污染审计）。
    lines.push(`(allow file-read* (subpath ${quote(SHELL_SELECT_DIR)}))`)
  }

  // 读放行：工作区 + 项目目录 + Node 解释器目录（+ 穿过家目录所需的祖先字面量）。
  // 放在 deny 之后：Seatbelt 规则后写者生效，工作区在家目录之下也能被重新放行。
  if (readPaths.length > 0) {
    const clauses = readPaths.map((path) => `(subpath ${quote(path)})`)
    lines.push(`(allow file-read*\n  ${clauses.join('\n  ')})`)
  }

  // 所以这里必须把 file-read* 与 process-exec 成对写上；默认空数组时逐字节不变。
  // （SBPL 没有 `file-exec*` 这个操作名——那是本工程早先的笔误；执行谓词是 `process-exec`。）
  if (readExec.length > 0) {
    const clauses = readExec.map((path) => `(subpath ${quote(path)})`)
    lines.push(`(allow file-read* process-exec\n  ${clauses.join('\n  ')})`)
  }

  if (readPaths.length > 0 || readExec.length > 0) {
    const ancestors = unique([...readPaths, ...readExec].flatMap(ancestorLiterals))
    // 祖先目录只给**元数据**：getcwd / stat / 路径穿越需要它，但读目录内容（readdir）
    // 仍按 deny 走。M3 实测：用 file-read* 放行祖先会让 `/private/var` 之类的被 deny
    // 目录仍然可枚举（工作区落在其子树里时祖先必然包含它），等于没关住。
    if (ancestors.length > 0) {
      const literalClauses = ancestors.map((path) => `(literal ${quote(path)})`)
      lines.push(`(allow file-read-metadata\n  ${literalClauses.join('\n  ')})`)
    }
  }

  // 写边界：默认全局拒绝，只留工作区 / 项目目录 / 本次授权放开的路径。
  lines.push('(deny file-write*)')
  if (writePaths.length > 0) {
    const clauses = writePaths.map((path) => `(subpath ${quote(path)})`)
    lines.push(`(allow file-write*\n  ${clauses.join('\n  ')})`)
  }
  // 顺序在第 6 条 deny 之后（Seatbelt 后写者生效），因此只重新打开这一个设备节点。
  lines.push('(allow file-write-data (literal "/dev/null"))')

  // 网络二值化（A3）：ASSISTED = deny，其余 = allow。
  lines.push(policy === 'ASSISTED' ? '(deny network*)' : '(allow network*)')

  return { sbpl: lines.join('\n'), fullAccess: false }
}
