import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type { CodeFileChange } from '@personal/persistence'
import {
  CodeTaskError,
  codeBranchFor,
  codeWorktreePathFor,
  normalizeRepoPath,
  safeTaskSegment,
} from './code-types.ts'


export const DEFAULT_GIT_TIMEOUT_MS = 60_000
const MAX_GIT_OUTPUT_BYTES = 256 * 1024 * 1024
/** 禁用仓库 hooks 的配置（与 dsh 同口径；不让用户仓库的 hook 在引擎的 worktree 里跑）。 */
const GIT_SAFETY_CONFIG = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.attributesfile=/dev/null',
  '-c',
  'core.autocrlf=false',
  '-c',
  'filter.lfs.smudge=',
  '-c',
  'filter.lfs.clean=',
  '-c',
  'filter.lfs.process=',
  '-c',
  'filter.lfs.required=false',
] as const

const READONLY_FILTER_KEY_PATTERN = '^(filter\\..*\\.(clean|smudge|process|required)|diff\\..*\\.(textconv|command))$'
const READONLY_FILTER_KEY_REGEX = /^(?:filter\..*\.(?:clean|smudge|process|required)|diff\..*\.(?:textconv|command))$/u

function readonlySafetyArgs(
  runner: GitRunner,
  cwd: string,
  timeoutMs: number,
): string[] {
  const args: string[] = [...GIT_SAFETY_CONFIG]
  const listed = tryGit(
    runner,
    ['config', '--includes', '--get-regexp', READONLY_FILTER_KEY_PATTERN],
    { cwd, timeoutMs },
  )
  // 退出码 1 = 没有任何匹配项（git config 的约定），属于正常情况。
  if (listed.code === 1 && listed.stdout.length === 0) return args
  if (listed.code !== 0) {
    throw new CodeTaskError(
      'CODE_GIT_FAILED',
      '读取仓库过滤器配置失败：无法确认只读快照不会执行外部 filter，已拒绝继续生成 diff'
      + `（git config 退出码 ${String(listed.code)}：${listed.stderr.trim() || '无 stderr'}）`,
      { code: listed.code, stderr: listed.stderr },
    )
  }
  for (const line of decode(listed).split('\n')) {
    const key = line.trim().split(/\s+/u)[0]
    if (key === undefined || key.length === 0) continue
    if (!READONLY_FILTER_KEY_REGEX.test(key)) continue
    args.push('-c', key.endsWith('.required') ? `${key}=false` : `${key}=`)
  }
  return args
}

export interface GitRunOptions {
  cwd: string
  env?: Record<string, string>
  timeoutMs?: number
}

export interface GitRunResult {
  code: number
  stdout: Buffer
  stderr: string
  timedOut: boolean
}

export type GitRunner = (args: readonly string[], options: GitRunOptions) => GitRunResult

/**
 * 生成只读快照时需要的**最小宿主环境**（只有家目录 / 临时目录等，不含任何密钥，
 * 也**不含 PATH**：让 Worker 注入的净化 runner 继续用可信 PATH，而不是宿主 PATH）。
 * `defaultGitRunner` 在调用方没给 `env` 时仍走完整宿主环境；显式给 `env` 时只用调用方那份。
 */
const GIT_SNAPSHOT_ENV_KEYS = [
  'HOME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'USER',
  'SHELL',
  'LANG',
  'LC_ALL',
  'TERM',
  'SystemRoot',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
] as const

/** 只读快照的临时 index 环境（最小宿主变量 + `GIT_INDEX_FILE`，不含任何密钥）。 */
export function snapshotGitEnv(indexFile: string): Record<string, string> {
  const env: Record<string, string> = { GIT_INDEX_FILE: indexFile }
  for (const key of GIT_SNAPSHOT_ENV_KEYS) {
    const value = process.env[key]
    if (typeof value === 'string' && value.length > 0) env[key] = value
  }
  return env
}

/** 默认 runner：真实子进程，独立超时，输出上限 256MB（大 patch 也够）。 */
export const defaultGitRunner: GitRunner = (args, options) => {
  try {
    let baseEnv: Record<string, string | undefined>
    if (options.env === undefined) {
      const inherited: NodeJS.ProcessEnv = { ...process.env }
      delete inherited.GIT_DIR
      delete inherited.GIT_WORK_TREE
      delete inherited.GIT_INDEX_FILE
      delete inherited.GIT_COMMON_DIR
      delete inherited.GIT_OBJECT_DIRECTORY
      delete inherited.GIT_ALTERNATE_OBJECT_DIRECTORIES
      baseEnv = inherited
    } else if (options.env.PATH === undefined && process.env.PATH !== undefined) {
      /**
       * 调用方环境没有 PATH 时补一条**仅用于解析 `git` 可执行文件**的 PATH：
       * 它不含任何密钥；Worker 的净化环境自带可信 PATH，绝不会走到这个分支。
       */
      baseEnv = { ...options.env, PATH: process.env.PATH }
    } else {
      baseEnv = options.env
    }
    const stdout = execFileSync('git', [...args], {
      cwd: options.cwd,
      env: {
        ...baseEnv,
        GIT_TERMINAL_PROMPT: '0',
      },
      timeout: options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
      maxBuffer: MAX_GIT_OUTPUT_BYTES,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return {
      code: 0,
      stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout)),
      stderr: '',
      timedOut: false,
    }
  } catch (error) {
    const failure = error as {
      status?: number | null
      stdout?: Buffer | string
      stderr?: Buffer | string
      code?: string
      killed?: boolean
      signal?: string | null
    }
    const timedOut = failure.code === 'ETIMEDOUT' || (failure.killed === true && failure.signal === 'SIGTERM')
    return {
      code: typeof failure.status === 'number' ? failure.status : -1,
      stdout: Buffer.isBuffer(failure.stdout)
        ? failure.stdout
        : typeof failure.stdout === 'string'
          ? Buffer.from(failure.stdout)
          : Buffer.alloc(0),
      stderr: Buffer.isBuffer(failure.stderr)
        ? failure.stderr.toString('utf8')
        : typeof failure.stderr === 'string'
          ? failure.stderr
          : timedOut
            ? `git 超时（>${String(options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS)}ms）`
            : failure.code === 'ENOENT'
              ? '找不到 git 可执行文件'
              : String(error),
      timedOut,
    }
  }
}

function decode(result: GitRunResult): string {
  return result.stdout.toString('utf8')
}

/** 跑一条 git 命令；非零退出直接抛（带 stderr 与命令标签，便于用户定位）。 */
function runGit(
  runner: GitRunner,
  args: readonly string[],
  options: GitRunOptions,
  label: string,
): GitRunResult {
  const result = runner(args, options)
  if (result.code !== 0) {
    throw new CodeTaskError('CODE_GIT_FAILED', `${label}失败（git ${args[0] ?? ''} 退出码 ${String(result.code)}）：${result.stderr.trim()}`, {
      args: [...args],
      code: result.code,
      stderr: result.stderr,
      timedOut: result.timedOut,
    })
  }
  return result
}

function tryGit(runner: GitRunner, args: readonly string[], options: GitRunOptions): GitRunResult {
  return runner(args, options)
}

// ───────────────────────── 仓库 / 提交 / 分支 ─────────────────────────

/**
 * 规范化路径（macOS 的 `/var` → `/private/var` 这一类符号链接会让 git 输出与
 * 调用方传入的字符串对不上，进而把「已注册 worktree」误判成不存在）。
 * 路径尚不存在时，向上找到第一个存在的祖先再逐段拼回。
 */
export function canonicalizePath(path: string): string {
  const absolute = resolve(path)
  try {
    return realpathSync(absolute)
  } catch {
    const parent = dirname(absolute)
    if (parent === absolute) return absolute
    return join(canonicalizePath(parent), basename(absolute))
  }
}

/** 解析 origin workspace 所在的仓库根；不是 git 仓库 → CODE_NOT_A_GIT_REPOSITORY。 */
export function resolveRepoRoot(originWorkspace: string, runner: GitRunner = defaultGitRunner): string {
  const absolute = canonicalizePath(originWorkspace)
  if (!existsSync(absolute) || !statSync(absolute).isDirectory()) {
    throw new CodeTaskError('CODE_NOT_A_GIT_REPOSITORY', `工作区不存在或不是目录：${absolute}`)
  }
  const inside = tryGit(runner, ['rev-parse', '--is-inside-work-tree'], { cwd: absolute })
  if (inside.code !== 0 || decode(inside).trim() !== 'true') {
    throw new CodeTaskError('CODE_NOT_A_GIT_REPOSITORY', `工作区不在 git 工作树内：${absolute}`, {
      stderr: inside.stderr.trim(),
    })
  }
  const top = runGit(runner, ['rev-parse', '--show-toplevel'], { cwd: absolute }, '解析仓库根')
  const root = decode(top).trim()
  if (root.length === 0) throw new CodeTaskError('CODE_NOT_A_GIT_REPOSITORY', `git 没有返回仓库根：${absolute}`)
  return canonicalizePath(root)
}

/** 把任意 rev 解析成完整 commit sha；不存在 / 不是 commit → CODE_BASE_COMMIT_INVALID。 */
export function resolveCommit(repoRoot: string, rev: string, runner: GitRunner = defaultGitRunner): string {
  const result = tryGit(runner, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], { cwd: repoRoot })
  const sha = decode(result).trim()
  if (result.code !== 0 || !/^[0-9a-f]{40}([0-9a-f]{24})?$/u.test(sha)) {
    throw new CodeTaskError('CODE_BASE_COMMIT_INVALID', `不是有效 commit：${rev}`, { stderr: result.stderr.trim() })
  }
  return sha
}

export function headCommit(repoRoot: string, runner: GitRunner = defaultGitRunner): string {
  return resolveCommit(repoRoot, 'HEAD', runner)
}

export function branchExists(repoRoot: string, branch: string, runner: GitRunner = defaultGitRunner): boolean {
  const result = tryGit(runner, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: repoRoot })
  return result.code === 0
}

/** 已注册 worktree 的登记信息（`git worktree list --porcelain` 解析结果）。 */
export interface WorktreeRegistrationEntry {
  path: string
  /** 形如 `refs/heads/<branch>`；detached / bare 时为 null。 */
  branch: string | null
  head: string | null
  bare: boolean
  detached: boolean
}

/** 列出已注册 worktree 的完整登记信息（路径已 canonicalize）。 */
export function listWorktreeEntries(
  repoRoot: string,
  runner: GitRunner = defaultGitRunner,
): WorktreeRegistrationEntry[] {
  const result = runGit(runner, ['worktree', 'list', '--porcelain'], { cwd: repoRoot }, '列出 worktree')
  const entries: WorktreeRegistrationEntry[] = []
  let current: WorktreeRegistrationEntry | null = null
  for (const raw of decode(result).split('\n')) {
    const line = raw.trimEnd()
    if (line.startsWith('worktree ')) {
      if (current !== null) entries.push(current)
      current = {
        path: canonicalizePath(line.slice('worktree '.length).trim()),
        branch: null,
        head: null,
        bare: false,
        detached: false,
      }
      continue
    }
    if (current === null) continue
    if (line.startsWith('HEAD ')) current.head = line.slice('HEAD '.length).trim()
    else if (line === 'bare') current.bare = true
    else if (line === 'detached') current.detached = true
    else if (line.startsWith('branch ')) current.branch = line.slice('branch '.length).trim()
  }
  if (current !== null) entries.push(current)
  return entries
}

/** 列出已注册 worktree 的路径（`git worktree list --porcelain` 解析）。 */
export function listWorktreePaths(repoRoot: string, runner: GitRunner = defaultGitRunner): string[] {
  return listWorktreeEntries(repoRoot, runner).map((entry) => entry.path)
}

/**
 * 把 `.agents/` 写进**本地** `.git/info/exclude`（不动任何被跟踪的文件）。
 *
 * 为什么必须做：worktree 路径固定在 `<repo>/.agents/worktrees/<task>`（契约 §3），
 * 不排除的话 origin 的 `git status` 永远多一条 untracked——回收前的 dirty 检查
 * 会把它当成用户改动。这是本地仓库元数据，不会进提交、不会影响别人的克隆。
 * 失败只返回 false（不阻断建 worktree；dirty 检查按「与 patch 文件是否重叠」判定，
 * `.agents/` 不在 patch 里，最多是状态噪声）。
 */
export function ensureAgentsExcluded(repoRoot: string, runner: GitRunner = defaultGitRunner): boolean {
  try {
    const common = runGit(runner, ['rev-parse', '--git-common-dir'], { cwd: repoRoot }, '解析 git 公共目录')
    const commonDirRaw = decode(common).trim()
    if (commonDirRaw.length === 0) return false
    const commonDir = isAbsolute(commonDirRaw) ? commonDirRaw : resolve(repoRoot, commonDirRaw)
    const excludePath = join(commonDir, 'info', 'exclude')
    const existing = existsSync(excludePath) ? readFileSync(excludePath, 'utf8') : ''
    const lines = existing.split('\n').map((line) => line.trim())
    if (lines.includes('.agents/') || lines.includes('.agents')) return true
    const prefix = existing.length === 0 || existing.endsWith('\n') ? existing : `${existing}\n`
    writeFileSync(excludePath, `${prefix}.agents/\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

// ───────────────────────── worktree 创建 / 删除 ─────────────────────────

export interface CreateWorktreeInput {
  /** 仓库根（已经是 `--show-toplevel` 的结果）。 */
  repoRoot: string
  taskId: string
  /** 目标 base commit（缺省 HEAD）；可以是 rev，返回值里是完整 sha。 */
  baseCommit?: string
  /** 覆盖分支名（测试 / 特殊场景）；缺省 `codeBranchFor(taskId)`。 */
  branch?: string
  /** 覆盖 worktree 路径（测试 / 特殊场景）；缺省 `<repo>/.agents/worktrees/<task>`。 */
  worktreePath?: string
  runner?: GitRunner
  timeoutMs?: number
}

export interface CreatedWorktree {
  repoRoot: string
  worktreePath: string
  branch: string
  baseCommit: string
  /** `.agents/` 是否已进本地 exclude（false = 状态噪声，不阻断）。 */
  agentsExcluded: boolean
}

/**
 * 创建命名分支 + worktree（dsh 创建语义的抄改版）。
 *
 * 顺序固定：校验仓库 / 解析 base → 分支与路径冲突检查（**先检查，失败不留半截**）
 * → `worktree add --no-checkout -b <branch> <path> <base>` → `reset --hard <base>`
 * （--no-checkout 之后由 reset 填工作树，避免 checkout 期间跑用户 hooks）。
 * 任何一步失败都会回滚已建的分支 / 目录。
 *
 * 源工作区的 staged/unstaged/untracked 一律不复制：`git worktree add` 从 commit 建新树，
 * 脏内容只留在 origin（契约 §3 步 1）。
 */
export function createGitWorktree(input: CreateWorktreeInput): CreatedWorktree {
  const runner = input.runner ?? defaultGitRunner
  const timeoutMs = input.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS
  const repoRoot = canonicalizePath(input.repoRoot)
  const inside = tryGit(runner, ['rev-parse', '--is-inside-work-tree'], { cwd: repoRoot, timeoutMs })
  if (inside.code !== 0 || decode(inside).trim() !== 'true') {
    throw new CodeTaskError('CODE_NOT_A_GIT_REPOSITORY', `不是 git 工作树：${repoRoot}`)
  }
  const baseCommit = input.baseCommit === undefined ? headCommit(repoRoot, runner) : resolveCommit(repoRoot, input.baseCommit, runner)
  const branch = input.branch ?? codeBranchFor(input.taskId)
  const worktreePath = canonicalizePath(input.worktreePath ?? codeWorktreePathFor(repoRoot, input.taskId))

  if (branchExists(repoRoot, branch, runner)) {
    throw new CodeTaskError('CODE_BRANCH_EXISTS', `分支已存在：${branch}（编码任务各自独立分支，冲突即失败，不静默换名）`)
  }
  if (existsSync(worktreePath)) {
    throw new CodeTaskError('CODE_PATH_EXISTS', `worktree 路径已存在：${worktreePath}`)
  }
  if (listWorktreePaths(repoRoot, runner).includes(worktreePath)) {
    throw new CodeTaskError('CODE_PATH_EXISTS', `worktree 路径已注册：${worktreePath}`)
  }

  const agentsExcluded = ensureAgentsExcluded(repoRoot, runner)
  const options: GitRunOptions = { cwd: repoRoot, timeoutMs }
  let created = false
  try {
    runGit(
      runner,
      [...GIT_SAFETY_CONFIG, 'worktree', 'add', '--no-checkout', '-b', branch, worktreePath, baseCommit],
      options,
      '创建 worktree',
    )
    created = true
    runGit(runner, [...GIT_SAFETY_CONFIG, 'reset', '--hard', baseCommit], { cwd: worktreePath, timeoutMs }, '重置 worktree 到 base')
    const head = headCommit(worktreePath, runner)
    if (head !== baseCommit) {
      throw new CodeTaskError('CODE_GIT_FAILED', `worktree HEAD (${head}) 与 base (${baseCommit}) 不一致：拒绝继续`, {
        head,
        baseCommit,
      })
    }
  } catch (error) {
    if (created) rollbackWorktree(repoRoot, worktreePath, branch, runner, timeoutMs)
    throw error
  }

  return { repoRoot, worktreePath, branch, baseCommit, agentsExcluded }
}

function rollbackWorktree(
  repoRoot: string,
  worktreePath: string,
  branch: string,
  runner: GitRunner,
  timeoutMs: number,
): void {
  tryGit(runner, ['worktree', 'remove', '--force', worktreePath], { cwd: repoRoot, timeoutMs })
  tryGit(runner, ['worktree', 'prune'], { cwd: repoRoot, timeoutMs })
  tryGit(runner, ['branch', '-D', branch], { cwd: repoRoot, timeoutMs })
  rmSync(worktreePath, { recursive: true, force: true })
}

export interface RemoveWorktreeInput {
  repoRoot: string
  worktreePath: string
  runner?: GitRunner
  timeoutMs?: number
}

/**
 * 删除 worktree（**保留分支与记录**，契约 §3 步 13 / §5）。
 * 路径已不存在时只做 prune；返回是否真的删了目录。
 */
export function removeGitWorktree(input: RemoveWorktreeInput): { removed: boolean; registered: boolean } {
  const runner = input.runner ?? defaultGitRunner
  const repoRoot = canonicalizePath(input.repoRoot)
  const worktreePath = canonicalizePath(input.worktreePath)
  const timeoutMs = input.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS
  const registered = listWorktreePaths(repoRoot, runner).includes(worktreePath)
  if (!registered) {
    // 已经没了 / 从未注册：不删分支、不碰用户文件，只清掉 git 的登记残留。
    tryGit(runner, ['worktree', 'prune'], { cwd: repoRoot, timeoutMs })
    return { removed: false, registered: false }
  }
  runGit(runner, ['worktree', 'remove', '--force', worktreePath], { cwd: repoRoot, timeoutMs }, '删除 worktree')
  tryGit(runner, ['worktree', 'prune'], { cwd: repoRoot, timeoutMs })
  return { removed: !existsSync(worktreePath), registered: true }
}

// ───────────────────────── 文件哈希（磁盘快照） ─────────────────────────

function hashBuffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

/**
 * 按 git blob 语义哈希一个工作树路径：
 * - 普通文件 → 内容 sha256；
 * - 符号链接 → **链接目标字符串**的 sha256（git 把符号链接存成目标路径的 blob，
 *   读目标文件内容会得到和 git 不一致的 hash）；
 * - 不存在 → null。
 */
export function hashWorktreePath(worktreePath: string, path: string): string | null {
  const absolute = join(worktreePath, path)
  let stats
  try {
    stats = lstatSync(absolute)
  } catch {
    return null
  }
  if (stats.isSymbolicLink()) return hashBuffer(Buffer.from(readlinkSync(absolute), 'utf8'))
  if (stats.isDirectory()) {
    throw new CodeTaskError('CODE_GIT_FAILED', `路径是目录，不能出现在 diff 文件清单里：${path}`)
  }
  return hashBuffer(readFileSync(absolute))
}

function readPathAtCommit(
  repoRoot: string,
  commit: string,
  path: string,
  runner: GitRunner,
  timeoutMs: number,
): Buffer | null {
  const result = tryGit(runner, ['show', `${commit}:${path}`], { cwd: repoRoot, timeoutMs })
  return result.code === 0 ? result.stdout : null
}

// ───────────────────────── 真实 unified diff ─────────────────────────

function parseNameStatus(raw: string): Array<{ code: string; path: string }> {
  const tokens = raw.split('\0')
  const entries: Array<{ code: string; path: string }> = []
  let index = 0
  while (index < tokens.length) {
    const code = tokens[index]
    index += 1
    if (code === undefined || code.length === 0) continue
    const path = tokens[index]
    index += 1
    if (path === undefined || path.length === 0) {
      throw new CodeTaskError('CODE_GIT_FAILED', `git diff --name-status 输出畸形：${JSON.stringify(code)} 后没有路径`)
    }
    // --no-renames 下只会出现 A/M/D/T；R/C 说明参数失效或用户配置干扰，fail loud。
    if (!/^[AMDT]$/u.test(code)) {
      throw new CodeTaskError('CODE_GIT_FAILED', `不支持的变更类型 ${code}（${path}）：diff 只允许 created/modified/deleted`)
    }
    entries.push({ code, path })
  }
  return entries
}

function statusOf(code: string): CodeFileChange['status'] {
  if (code === 'A') return 'created'
  if (code === 'D') return 'deleted'
  return 'modified' // M / T
}

export interface WorktreeSnapshot {
  patch: string
  files: CodeFileChange[]
}

/**
 * 以 `baseCommit` 为基准生成 worktree 当前状态的真实 unified diff + 每文件前后 sha256。
 *
 * 实现要点：用**临时 index**（`GIT_INDEX_FILE` 指向 tmp 目录）跑 `read-tree base` +
 * `add -A`，再 `diff --cached base`——这样能同时覆盖：
 * - created（untracked 新文件）：`git diff base` 默认看不到，临时 index 收进来；
 * - deleted（工作树删掉的跟踪文件）；
 * - 用户真实 index 不被污染（不 `git add` 到仓库 index）。
 *
 * 契约 §4 要求「diff 与磁盘一致由前后快照 hash 校验（非 git 描述）」：
 * before 从 `git show base:path` 读并按 sha256 算，after 从磁盘读并按 sha256 算；
 * 生成后再复核一次 after（防止生成期间文件被并发改），不一致直接 fail loud。
 */
export function snapshotWorktreeDiff(input: {
  worktreePath: string
  baseCommit: string
  repoRoot?: string
  runner?: GitRunner
  timeoutMs?: number
}): WorktreeSnapshot {
  const runner = input.runner ?? defaultGitRunner
  const timeoutMs = input.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS
  const worktreePath = canonicalizePath(input.worktreePath)
  const repoRoot = canonicalizePath(input.repoRoot ?? worktreePath)
  if (!existsSync(worktreePath) || !existsSync(join(worktreePath, '.git'))) {
    throw new CodeTaskError('CODE_WORKTREE_MISSING', `worktree 不存在或已损坏：${worktreePath}`)
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'code-diff-index-'))
  try {
    // 只带解析 git 所需的最小宿主变量 + 临时 index；Worker 注入的 runner 会用自己
    // 净化后的白名单环境整体覆盖（绝不把宿主密钥合并回来）。
    const env = snapshotGitEnv(join(tempDir, 'index'))
    // P0-4：只读快照绝不让仓库自定义 clean/smudge/textconv 过滤器执行。
    const safety = readonlySafetyArgs(runner, worktreePath, timeoutMs)
    runGit(runner, [...safety, 'read-tree', input.baseCommit], { cwd: worktreePath, env, timeoutMs }, '准备临时 index')
    runGit(runner, [...safety, 'add', '-A', '--', '.'], { cwd: worktreePath, env, timeoutMs }, '快照工作树到临时 index')
    const patchResult = runGit(
      runner,
      // quotePath=false：中文 / 空格路径在 patch 里保持可读（未加引号的原始 UTF-8）；
      // `git apply` 两种形态都认，但用户审阅（契约 §5）不该看到 \344\270\255 这种转义。
      [...safety, '-c', 'core.quotePath=false', 'diff', '--cached', '--binary', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', input.baseCommit],
      { cwd: worktreePath, env, timeoutMs },
      '生成 unified diff',
    )
    // 文本 patch 必须是合法 UTF-8：库列是 TEXT，非 UTF-8 字节会在落库/回读时被替换，
    // 那样「审阅的 patch」和「apply 的 patch」就不再是同一份内容。宁可 fail loud。
    let patch: string
    try {
      patch = new TextDecoder('utf-8', { fatal: true }).decode(patchResult.stdout)
    } catch {
      throw new CodeTaskError(
        'CODE_GIT_FAILED',
        'unified diff 含非 UTF-8 字节（源文件可能不是 UTF-8）：当前版本不支持该文件编码，请先转码或排除该文件',
      )
    }
    const nameStatus = decode(
      runGit(
        runner,
        [...safety, 'diff', '--cached', '--name-status', '-z', '--no-renames', input.baseCommit],
        { cwd: worktreePath, env, timeoutMs },
        '读取变更清单',
      ),
    )

    const files: CodeFileChange[] = []
    for (const entry of parseNameStatus(nameStatus)) {
      const path = normalizeRepoPath(entry.path)
      if (path === null) {
        throw new CodeTaskError('CODE_GIT_FAILED', `git 返回了越界路径：${JSON.stringify(entry.path)}`)
      }
      const status = statusOf(entry.code)
      const before = status === 'created' ? null : readPathAtCommit(repoRoot, input.baseCommit, path, runner, timeoutMs)
      if (status !== 'created' && before === null) {
        throw new CodeTaskError('CODE_GIT_FAILED', `base ${input.baseCommit} 里读不到 ${path}，但 git 说它存在`)
      }
      const after = status === 'deleted' ? null : hashWorktreePath(worktreePath, path)
      if (status !== 'deleted' && after === null) {
        throw new CodeTaskError('CODE_WORKTREE_DIVERGED', `生成 diff 时文件已消失：${path}（并发写入？请重试）`)
      }
      // git 索引内容必须与磁盘字节一致：`.gitattributes` 的 text 归一化 / 自定义 clean
      // filter 会让 patch 与磁盘不同（apply 回 origin 会得到另一份字节）。宁可 fail loud，
      // 也不让「diff vN」与实际文件悄悄不一致。
      if (after !== null) {
        const indexed = tryGit(runner, ['cat-file', 'blob', `:${path}`], { cwd: worktreePath, env, timeoutMs })
        if (indexed.code !== 0 || hashBuffer(indexed.stdout) !== after) {
          throw new CodeTaskError(
            'CODE_WORKTREE_DIVERGED',
            `git 索引内容与磁盘不一致：${path}（检查 .gitattributes 文本归一化 / clean filter；本引擎要求 diff 字节 = 磁盘字节）`,
            { path },
          )
        }
      }
      files.push({
        path,
        beforeSha: before === null ? null : hashBuffer(before),
        afterSha: after,
        status,
      })
    }
    files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))

    // 前后快照复核：patch 生成后磁盘若又被改，afterSha 与磁盘不再一致 → 拒绝落库。
    for (const file of files) {
      if (!pathMatchesDisk(worktreePath, file)) {
        throw new CodeTaskError('CODE_WORKTREE_DIVERGED', `diff 与磁盘不一致：${file.path}（生成期间被并发修改）`, {
          path: file.path,
        })
      }
    }
    return { patch, files }
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

function pathMatchesDisk(worktreePath: string, file: CodeFileChange): boolean {
  const actual = hashWorktreePath(worktreePath, file.path)
  return file.status === 'deleted' ? actual === null : actual !== null && actual === file.afterSha
}

/** 复核一条已落库的 diff 与当前磁盘是否一致（UI「外部修改」检测 / 回收前自检）。 */
export function verifyDiffAgainstDisk(input: {
  worktreePath: string
  files: readonly CodeFileChange[]
}): { ok: boolean; mismatches: Array<{ path: string; expected: string | null; actual: string | null }> } {
  const mismatches: Array<{ path: string; expected: string | null; actual: string | null }> = []
  for (const file of input.files) {
    const actual = hashWorktreePath(input.worktreePath, file.path)
    const expected = file.status === 'deleted' ? null : file.afterSha
    if (actual !== expected) mismatches.push({ path: file.path, expected, actual })
  }
  return { ok: mismatches.length === 0, mismatches }
}

/** 当前未提交改动清单（staged + unstaged + untracked），仓库相对路径；用于回收前 dirty 检查。 */
export function listDirtyPaths(repoRoot: string, runner: GitRunner = defaultGitRunner): string[] {
  const result = runGit(runner, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: repoRoot }, '读取工作区状态')
  const tokens = decode(result).split('\0')
  const paths: string[] = []
  let index = 0
  while (index < tokens.length) {
    const token = tokens[index]
    index += 1
    if (token === undefined || token.length === 0) continue
    if (token.length < 4) continue
    const status = token.slice(0, 2)
    const path = normalizeRepoPath(token.slice(3))
    if (path !== null) paths.push(path)
    // 重命名 / 复制：-z 形态的第二个 token 是旧路径；旧路径也要算脏。
    if (/[RC]/u.test(status)) {
      const oldPath = tokens[index]
      index += 1
      const normalizedOld = oldPath === undefined ? null : normalizeRepoPath(oldPath)
      if (normalizedOld !== null) paths.push(normalizedOld)
    }
  }
  return [...new Set(paths)]
}

// ───────────────────────── patch 应用（回收） ─────────────────────────

export interface ApplyPatchResult {
  ok: boolean
  /** 失败时的 git stderr / 说明（供 code_reclaims.conflict_details）。 */
  details: string
}

/**
 * 把 unified diff 应用到 origin 工作区（**只写工作树，不 stage、不 commit**）。
 *
 * 先 `--check` 再真 apply：check 通过后真 apply 仍可能因竞态失败（用户在两步之间改了文件），
 * 那一层由调用方记 CONFLICT。`git apply` 本身是全有或全无（不会 `--reject` 留半截）。
 */
export function applyPatchToWorkspace(input: {
  repoRoot: string
  patch: string
  runner?: GitRunner
  timeoutMs?: number
}): ApplyPatchResult {
  const runner = input.runner ?? defaultGitRunner
  const timeoutMs = input.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS
  const tempDir = mkdtempSync(join(tmpdir(), 'code-reclaim-'))
  const patchPath = join(tempDir, 'reclaim.patch')
  try {
    writeFileSync(patchPath, input.patch, 'utf8')
    const check = tryGit(runner, ['apply', '--check', '--binary', '--whitespace=nowarn', patchPath], {
      cwd: input.repoRoot,
      timeoutMs,
    })
    if (check.code !== 0) {
      return { ok: false, details: `git apply --check 失败：${check.stderr.trim() || `退出码 ${String(check.code)}`}` }
    }
    const applied = tryGit(runner, ['apply', '--binary', '--whitespace=nowarn', patchPath], {
      cwd: input.repoRoot,
      timeoutMs,
    })
    if (applied.code !== 0) {
      return { ok: false, details: `git apply 失败：${applied.stderr.trim() || `退出码 ${String(applied.code)}`}` }
    }
    return { ok: true, details: '' }
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

/** 反向应用（只用于「apply 成功后哈希复核失败」的兜底回滚）。 */
export function reversePatchFromWorkspace(input: {
  repoRoot: string
  patch: string
  runner?: GitRunner
  timeoutMs?: number
}): ApplyPatchResult {
  const runner = input.runner ?? defaultGitRunner
  const timeoutMs = input.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS
  const tempDir = mkdtempSync(join(tmpdir(), 'code-reclaim-revert-'))
  const patchPath = join(tempDir, 'reclaim.patch')
  try {
    writeFileSync(patchPath, input.patch, 'utf8')
    const applied = tryGit(runner, ['apply', '-R', '--binary', '--whitespace=nowarn', patchPath], {
      cwd: input.repoRoot,
      timeoutMs,
    })
    return applied.code === 0
      ? { ok: true, details: '' }
      : { ok: false, details: `反向回滚失败：${applied.stderr.trim() || `退出码 ${String(applied.code)}`}` }
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}
