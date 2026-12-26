import { createHash } from 'node:crypto'
import { readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { listWorkspaceRecords, type EngineStore, type WorkspaceRecord } from '@personal/persistence'
import type {
  FsBrowseDirectoriesResponse,
  FsBrowseEntry,
  ProjectRegisterResponse,
} from './workspace-register-contract.ts'
import { DEFAULT_PROJECT_SCENARIO_ID } from './workspace-register-contract.ts'

/**
 * 「登记真实项目」的两个底层能力：**只读目录浏览** 与 **工作区登记**。
 *
 * 为什么需要它们：领域命令 `workspace.create` 一直存在，但网页没有任何入口告诉用户
 * 「路径从哪来」——手打绝对路径既容易错，也没有任何合法性反馈。本文件只补最小读面 +
 * 一条登记薄壳；真正的写入仍是既有领域命令（`workspace.create`），不新建第二条写路径。
 *
 * 安全边界（从严）：
 * 1. 浏览请求必须 realpath 成功且是目录；**只列一层子目录名**，不列文件、不读内容；
 * 2. 系统目录 / 家目录私有目录 / 密钥目录硬拒绝（前缀 + 精确段名两道）；
 * 3. 子目录里的符号链接不跟进、不列出（与 `task-files.ts` 同纪律）；
 * 4. 每层目录数封顶 + 总耗时预算，命中即 `truncated:true` 并如实说明；
 * 5. 登记路径同样 realpath + 目录校验；同一 workdir 幂等返回既有工作区，不重复建行。
 *
 * 鉴权：两个能力都挂 `bus/*` 远程方法，继承既有 owner cookie fence（`/api/bus/*`）；
 * 本文件不接触网络，也不读任何文件内容。
 */

/** 每层最多列多少个目录（超出如实截断）。 */
export const FS_BROWSE_MAX_DIRECTORIES = 500

/** 单次浏览的枚举耗时预算（防超大目录把网页请求拖死）。 */
export const FS_BROWSE_TIME_BUDGET_MS = 750

/**
 * 硬黑名单：这些目录**本身及其子目录**都不允许浏览 / 登记。
 *
 * 与 `task-files.ts` 的敏感文件模式分开：那里是「文件内容不开放」，这里是「目录导航
 * 不开放」。项目根目录可能合法地叫 `token-service`，所以这里只按**精确段名**判定，
 * 不用 token/secret 的正则，避免误伤真实仓库。
 */
const BLOCKED_ABSOLUTE_PREFIXES: readonly string[] = [
  '/System',
  '/Library',
  '/Volumes',
  '/private/var',
  '/private/etc',
  '/usr',
  '/bin',
  '/sbin',
  '/dev',
]

const BLOCKED_HOME_DIRECTORIES: readonly string[] = ['Library', '.ssh', '.aws', '.gnupg', '.agent_engine', '.config']

/**
 * 精确段名命中即拒绝（浏览 / 登记共用）。
 *
 * 与 `task-files.ts` 的敏感基名模式同源（secret / credential / token / password 等），
 * 但只做**整段精确匹配**：`token-service` 这种真实项目名不会被误伤，`token/` 这种
 * 目录本身也不该被登记为项目根。
 */
const BLOCKED_SEGMENTS: readonly string[] = [
  '.ssh', '.aws', '.gnupg', '.git', '.agent_engine',
  '.secrets', 'secrets', '.secret', 'secret',
  '.credentials', 'credentials', '.credential', 'credential',
  '.tokens', 'tokens', '.token', 'token',
  '.password', 'password', '.passwd', 'passwd',
  '.env',
]

function normalizeForCompare(path: string): string {
  const resolved = resolve(path)
  return resolved.length > 1 ? resolved.replace(/\/+$/u, '') : resolved
}

function underPrefix(candidate: string, prefix: string): boolean {
  if (prefix === sep) return candidate.startsWith(sep)
  return candidate === prefix || candidate.startsWith(`${prefix}${sep}`)
}

function realpathOrUndefined(path: string): string | undefined {
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** 硬黑名单（系统目录 + 家目录私有目录）；lexical 与 realpath 都要查。 */
export function isBlockedDirectory(path: string, home: string = homedir()): boolean {
  const candidate = normalizeForCompare(path)
  const homeBlocked = BLOCKED_HOME_DIRECTORIES.map((name) => normalizeForCompare(join(home, name)))
  for (const prefix of [...BLOCKED_ABSOLUTE_PREFIXES.map(normalizeForCompare), ...homeBlocked]) {
    if (underPrefix(candidate, prefix)) return true
  }
  return false
}

/** 精确敏感段（`.ssh` / `.git` / `secrets` …）：浏览与登记都拒绝。 */
export function hasBlockedSegment(path: string): boolean {
  const segments = path.split(/[\\/]+/u).filter((segment) => segment.length > 0)
  return segments.some((segment) => BLOCKED_SEGMENTS.includes(segment.toLowerCase()))
}

function blockedReason(path: string, home: string = homedir()): string | undefined {
  if (isBlockedDirectory(path, home)) return '系统目录 / 私有目录不开放浏览'
  if (hasBlockedSegment(path)) return '敏感目录（密钥 / 版本库元数据）不开放浏览'
  return undefined
}

/**
 * 起点锚定集合：家目录 + 三个常见项目位置（存在且是目录才给）。
 *
 * 为什么锚定而不是「从 / 开始」：本地单用户场景里，从根目录逐层点进去既慢又容易
 * 误入系统目录；锚定集合覆盖绝大多数真实项目的父目录，同时仍允许路径输入兜底。
 */
export function browseRoots(home: string = homedir()): FsBrowseEntry[] {
  const candidates: Array<{ name: string; path: string }> = [
    { name: '主目录', path: home },
    { name: 'Desktop', path: join(home, 'Desktop') },
    { name: 'Documents', path: join(home, 'Documents') },
    { name: 'Downloads', path: join(home, 'Downloads') },
  ]
  const roots: FsBrowseEntry[] = []
  const seen = new Set<string>()
  for (const candidate of candidates) {
    const real = realpathOrUndefined(candidate.path)
    if (real === undefined || seen.has(real) || !isDirectory(real) || blockedReason(real, home) !== undefined) continue
    seen.add(real)
    roots.push({ name: candidate.name, path: real })
  }
  return roots
}

export interface BrowseDirectoriesOptions {
  home?: string
  maxDirectories?: number
  timeBudgetMs?: number
  now?: () => number
}

function browseFailure(code: string, message: string): FsBrowseDirectoriesResponse {
  return { ok: false, error: { code: `fs-browse/${code}`, message } }
}

/**
 * `bus/fsBrowseDirectories` 的实现：path 省略 = 返回起点锚定集合；给了就列这一层子目录。
 *
 * 失败一律结构化返回（不抛异常）：网页要把「不是绝对路径 / 不存在 / 不是目录 /
 * 敏感目录」如实展示给用户，而不是一句 500。
 */
export function browseDirectories(rawPath?: string, options: BrowseDirectoriesOptions = {}): FsBrowseDirectoriesResponse {
  const home = options.home ?? homedir()
  const roots = browseRoots(home)
  const text = typeof rawPath === 'string' ? rawPath.trim() : ''
  if (text.length === 0) {
    return { ok: true, path: '', parent: null, name: '', roots, directories: roots, truncated: false }
  }
  if (text.includes('\u0000')) return browseFailure('invalid-path', '路径含 NUL 字符，拒绝浏览')
  if (!isAbsolute(text)) return browseFailure('not-absolute', `只接受绝对路径（收到 ${JSON.stringify(text)}）`)

  const lexical = resolve(text)
  const blocked = blockedReason(lexical, home)
  if (blocked !== undefined) return browseFailure('forbidden', `${blocked}：${lexical}`)
  const real = realpathOrUndefined(lexical)
  if (real === undefined) return browseFailure('not-found', `目录不存在或不可解析：${lexical}`)
  const realBlocked = blockedReason(real, home)
  if (realBlocked !== undefined) return browseFailure('forbidden', `${realBlocked}：${real}`)
  if (!isDirectory(real)) return browseFailure('not-directory', `不是目录：${lexical}`)

  const maxDirectories = options.maxDirectories ?? FS_BROWSE_MAX_DIRECTORIES
  const deadline = (options.now ?? Date.now)() + (options.timeBudgetMs ?? FS_BROWSE_TIME_BUDGET_MS)
  const now = options.now ?? Date.now
  let entries
  try {
    entries = readdirSync(real, { withFileTypes: true })
  } catch (error) {
    return browseFailure('unreadable', `目录不可读：${real}（${error instanceof Error ? error.message : String(error)}）`)
  }
  entries.sort((left, right) => left.name.localeCompare(right.name))

  const directories: FsBrowseEntry[] = []
  let truncated = false
  let skippedSymlinks = 0
  let skippedSensitive = 0
  for (const entry of entries) {
    if (directories.length >= maxDirectories) {
      truncated = true
      break
    }
    if (now() > deadline) {
      truncated = true
      break
    }
    // 符号链接子目录不跟进、不列出（与 task-files 的扫描纪律一致）。
    if (entry.isSymbolicLink()) {
      skippedSymlinks += 1
      continue
    }
    if (!entry.isDirectory()) continue
    const child = join(real, entry.name)
    if (hasBlockedSegment(child) || isBlockedDirectory(child, home)) {
      skippedSensitive += 1
      continue
    }
    directories.push({ name: entry.name, path: child })
  }

  const notes: string[] = []
  if (truncated) notes.push(`子目录过多或读取超时：只列出前 ${directories.length} 个（不是全量）`)
  if (skippedSymlinks > 0) notes.push(`已跳过 ${skippedSymlinks} 个符号链接目录（不跟进）`)
  if (skippedSensitive > 0) notes.push(`已跳过 ${skippedSensitive} 个敏感 / 系统目录`)

  const parentCandidate = dirname(real)
  const parent = parentCandidate !== real && blockedReason(parentCandidate, home) === undefined ? parentCandidate : null
  return {
    ok: true,
    path: real,
    parent,
    name: basename(real),
    roots,
    directories,
    truncated,
    ...(notes.length === 0 ? {} : { note: notes.join('；') }),
  }
}

function registerFailure(code: string, message: string): ProjectRegisterResponse {
  return { ok: false, error: { code: `workspace-register/${code}`, message } }
}

export type ProjectWorkdirCheck =
  | { ok: true; workdir: string }
  | { ok: false; error: { code: string; message: string } }

/**
 * 登记路径校验（**不建任何东西**）：绝对路径 → realpath 成功 → 是目录 → 不在黑名单。
 *
 * 返回 realpath：同一目录经不同符号链接写法进入时，库里只应出现一份真实路径。
 */
export function validateProjectWorkdir(raw: unknown, home: string = homedir()): ProjectWorkdirCheck {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { ok: false, error: { code: 'workspace-register/invalid-path', message: 'workdir 必须是非空绝对路径' } }
  }
  const text = raw.trim()
  if (text.includes('\u0000')) {
    return { ok: false, error: { code: 'workspace-register/invalid-path', message: 'workdir 含 NUL 字符' } }
  }
  if (!isAbsolute(text)) {
    return { ok: false, error: { code: 'workspace-register/not-absolute', message: `workdir 必须是绝对路径（收到 ${JSON.stringify(text)}）` } }
  }
  const lexical = resolve(text)
  if (lexical === sep) {
    return { ok: false, error: { code: 'workspace-register/root-path', message: '不能把文件系统根目录登记为项目' } }
  }
  const blocked = blockedReason(lexical, home)
  if (blocked !== undefined) {
    return { ok: false, error: { code: 'workspace-register/forbidden', message: `${blocked}：${lexical}` } }
  }
  const real = realpathOrUndefined(lexical)
  if (real === undefined) {
    return { ok: false, error: { code: 'workspace-register/not-found', message: `目录不存在或不可解析：${lexical}` } }
  }
  const realBlocked = blockedReason(real, home)
  if (realBlocked !== undefined) {
    return { ok: false, error: { code: 'workspace-register/forbidden', message: `${realBlocked}：${real}` } }
  }
  if (!isDirectory(real)) {
    return { ok: false, error: { code: 'workspace-register/not-directory', message: `workdir 不是目录：${lexical}` } }
  }
  return { ok: true, workdir: real }
}

/** 同一 workdir 已登记？比较 realpath（旧行可能是未归一化的写法），回退 resolve。 */
export function findWorkspaceByWorkdir(store: EngineStore, workdir: string): WorkspaceRecord | undefined {
  const target = realpathOrUndefined(workdir) ?? resolve(workdir)
  for (const existing of listWorkspaceRecords(store)) {
    const candidate = realpathOrUndefined(existing.workdir) ?? resolve(existing.workdir)
    if (candidate === target) return existing
  }
  return undefined
}

function hashOf(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * 从项目名 / 目录名派生 workspace id。
 *
 * 领域层要求 id 是可做目录名的 ASCII（`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`），
 * 因此非 ASCII 名字（例：中文项目名）回退成 `project-<8 位哈希>`；用户可在对话框里
 * 把名字改成 ASCII 来获得可读 id，最终 id 以登记回执为准。
 */
export function deriveWorkspaceId(name: string, workdir: string, taken: (id: string) => boolean): string {
  const raw = name.trim().length > 0 ? name.trim() : basename(workdir)
  const ascii = raw
    .replace(/[^A-Za-z0-9._-]+/gu, '-')
    .replace(/^[^A-Za-z0-9]+/u, '')
    .replace(/[-._]+$/u, '')
    .slice(0, 48)
  const base = ascii.length > 0 ? ascii : `project-${hashOf(raw).slice(0, 8)}`
  if (!taken(base)) return base
  for (let index = 2; index <= 99; index += 1) {
    const candidate = `${base}-${index}`
    if (!taken(candidate)) return candidate
  }
  return `${base.slice(0, 40)}-${hashOf(workdir).slice(0, 8)}`
}

export { DEFAULT_PROJECT_SCENARIO_ID }
