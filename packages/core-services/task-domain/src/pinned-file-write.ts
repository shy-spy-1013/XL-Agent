/**
 * U1 · 用户确认后才执行的**带前置条件的文件写入**（纯库，零 Cordis / 零网络）。
 *
 * 为什么单列：表单提交的「新建 / 覆盖」必须与模型经 `run_command` 的普通写入区分开——
 * 前者是**用户已经确认过的唯一一次写入**（路径 + 内容 + 所见版本都钉死在持久输入队列里），
 * 后者行为完全不变。inspect（提交前真实检查）与写入（执行时权威检查）必须共用**同一份
 * 工作区解析与路径边界**，否则「检查说没有、写入时却覆盖了别人」又会重演。
 *
 * 词表按 dsh `@deepseek-ai/dsh-fs` 的 `FsWriteIntent` 语义抄改（createIfAbsent /
 * replaceIfVersion + 冲突码），原子提交按 `@deepseek-ai/dsh-atomic-write` 的
 * 「兄弟临时文件（`wx` 排他创建）+ rename 提交」形态抄改：
 * - 覆盖：写前复算 sha 与用户确认版本比对，相等才临时文件 + rename（读者只会看到旧或新完整内容）；
 * - 新建：临时文件 `wx` 创建后 `link` 到目标（目标已存在则 `EEXIST` 冲突），再删除临时文件，
 *   因此「第一次创建」是原子的、不会被并发的第二次创建覆盖。
 * 为什么没直接 import：`@deepseek-ai/dsh-atomic-write` 不是本仓直接依赖（仅在 pnpm 锁内被
 * dsh 其他包引用），直接 import 会破坏工作区依赖声明；这里照其形态抄改并在本注释标注来源。
 */
import { createHash, randomBytes } from 'node:crypto'
import {
  closeSync,
  existsSync,
  lstatSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs'
import { dirname, extname, isAbsolute, resolve, sep } from 'node:path'

/** 提交前检查的三种事实：不存在 / 已存在（含旧文可读性）/ 无法解析（路径与工作区原因）。 */
export type PinnedFileInspect =
  | { kind: 'absent' }
  | {
    kind: 'existing'
    sha256: string
    bytes: number
    mtime: number
    readable: boolean
    unreadableReason?: string
    text?: { content: string; truncated: boolean }
  }
  | { kind: 'unresolvable'; code: string; message: string }

export type PinnedWriteIntent = 'createIfAbsent' | 'replaceIfVersion'

/** 与 dsh-fs 同义的冲突码：调用方按码展示「已被别人创建 / 版本已过期」，磁盘一律不动。 */
export type PinnedWriteConflictCode = 'already-exists' | 'version-stale'

export type PinnedWriteFailureCode =
  | 'invalid-path'
  | 'outside-workspace'
  | 'sensitive-path'
  | 'not-a-file'
  | 'unreadable'
  | 'empty-content-clears-file'
  | 'missing-expected-version'
  | 'content-too-large'
  | 'io-error'

export interface PinnedWriteBeforeView {
  text: string
  sha256: string
  bytes: number
  truncated: boolean
}

export type PinnedWriteOutcome =
  | {
    ok: true
    change: 'created' | 'overwritten'
    absolute: string
    relative: string
    before: PinnedWriteBeforeView | null
    beforeReason?: string
    afterSha256: string
    bytes: number
  }
  | {
    ok: false
    conflict: PinnedWriteConflictCode
    /** 当前磁盘事实（冲突时必须如实回传；文件已消失时 sha 为 null）。 */
    currentSha256: string | null
    currentBytes: number
    message: string
  }
  | {
    ok: false
    rejection: PinnedWriteFailureCode
    message: string
  }

/** 单次写入内容上限（字符）：表单上限 64,000，这里是工具层兜底。 */
export const PINNED_WRITE_MAX_CONTENT_CHARS = 256_000
/** 旧文预览 / 对照基线读取上限（字节）：超出只回传前段并标 truncated。 */
export const PINNED_WRITE_BEFORE_MAX_BYTES = 64 * 1024
/** 检查时的哈希上限：更大的文件按「无法确认版本」处理，不用静默截断冒充完整旧文。 */
export const PINNED_INSPECT_MAX_BYTES = 32 * 1024 * 1024
/** 路径长度上限（与表单、bus/fileRead 同口径）。 */
export const PINNED_WRITE_MAX_PATH_CHARS = 200

const SNIFF_BYTES = 8 * 1024

const TEXTUAL_EXTENSIONS: ReadonlySet<string> = new Set([
  '.md', '.markdown', '.txt', '.text', '.log', '.json', '.jsonl', '.csv', '.tsv',
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.rb', '.go', '.rs', '.java',
  '.kt', '.swift', '.c', '.h', '.cpp', '.hpp', '.cs', '.php', '.yaml', '.yml',
  '.toml', '.ini', '.conf', '.html', '.htm', '.css', '.scss', '.less', '.xml',
  '.svg', '.sql', '.sh', '.zsh', '.bash', '.env.example',
])

/** 敏感路径（与 `bus/fileRead` 同模式：写入面同样拒绝 .env / 密钥 / 凭证）。 */
const SENSITIVE_BASENAME_PATTERNS: readonly RegExp[] = [
  /^\.env(?:\..*)?$/u,
  /^\.npmrc$/u,
  /^\.netrc$/u,
  /^\.pgpass$/u,
  /^\.htpasswd$/u,
  /^id_(?:rsa|dsa|ecdsa|ed25519)$/u,
  /^\.?(?:secret|secrets|credential|credentials|token|tokens|password|passwd)(?:\..*)?$/u,
  /(?:^|[._-])(?:secret|token|credential|password|passwd|private[-_]?key)(?:[._-]|$)/u,
]
const SENSITIVE_EXTENSIONS: readonly string[] = ['.pem', '.key', '.p12', '.pfx', '.keystore', '.jks', '.kdbx', '.asc', '.gpg']
const SENSITIVE_DIRS: readonly string[] = ['.ssh', '.aws', '.gnupg', '.secrets', 'secrets']

export function isSensitiveRelativePath(path: string): boolean {
  for (const segment of path.split(/[\\/]+/u).filter((part) => part.length > 0)) {
    const lower = segment.toLowerCase()
    if (SENSITIVE_DIRS.includes(lower)) return true
    if (SENSITIVE_BASENAME_PATTERNS.some((pattern) => pattern.test(lower))) return true
    if (SENSITIVE_EXTENSIONS.includes(extname(lower))) return true
  }
  return false
}

export interface ResolvedPinnedTarget {
  ok: true
  absolute: string
  relative: string
  root: string
  exists: boolean
}

export type ResolvedPinnedTargetFailure = {
  ok: false
  code: Extract<PinnedWriteFailureCode, 'invalid-path' | 'outside-workspace' | 'sensitive-path' | 'unreadable'>
  message: string
}

function insideRoot(root: string, target: string): boolean {
  return target === root || target.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)
}

function realpathOrUndefined(path: string): string | undefined {
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
}

/**
 * 目标解析（inspect 与写入共用）：词法边界 + realpath 双边界 + 敏感路径。
 *
 * 与只读面 `resolveWorkspaceFile` 的差别只有一处：文件**可以不存在**（新建），
 * 因此 realpath 校验落在**父目录**上——`notes/../.ssh/x` 这类词法攻击先在词法段被拒，
 * 指向工作区外的符号链接目录也会在这里被 realpath 拒绝。
 */
export function resolvePinnedTarget(workspaceRoot: string, rawPath: string): ResolvedPinnedTarget | ResolvedPinnedTargetFailure {
  const path = rawPath.trim()
  if (path.length === 0) return { ok: false, code: 'invalid-path', message: '文件路径不能为空' }
  if (path.length > PINNED_WRITE_MAX_PATH_CHARS) {
    return { ok: false, code: 'invalid-path', message: `路径太长（上限 ${String(PINNED_WRITE_MAX_PATH_CHARS)} 字符）` }
  }
  if (path.includes('\u0000')) return { ok: false, code: 'invalid-path', message: '路径含 NUL 字符' }
  if (path.includes('\\')) return { ok: false, code: 'invalid-path', message: '路径不接受反斜杠（用 / 分隔）' }
  if (isAbsolute(path)) return { ok: false, code: 'outside-workspace', message: '只接受任务工作区内的相对路径' }
  const segments = path.split('/')
  if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
    return { ok: false, code: 'outside-workspace', message: '路径含空段 / `.` / `..`：拒绝越界访问' }
  }
  if (isSensitiveRelativePath(path)) {
    return { ok: false, code: 'sensitive-path', message: '敏感文件（.env / 密钥 / token / 凭证模式）不开放写入' }
  }
  const lexicalRoot = resolve(workspaceRoot)
  const lexicalTarget = resolve(lexicalRoot, path)
  if (!insideRoot(lexicalRoot, lexicalTarget) || lexicalTarget === lexicalRoot) {
    return { ok: false, code: 'outside-workspace', message: '路径越出任务工作区' }
  }
  const root = realpathOrUndefined(lexicalRoot)
  if (root === undefined) {
    return { ok: false, code: 'unreadable', message: '任务工作区不存在或不可访问' }
  }
  const parent = dirname(lexicalTarget)
  // 目标目录可能还不存在（`notes/a.md` 的新建）：用**最近的已存在祖先**做 realpath 边界，
  // 不能因为目录未创建就把一个合法的相对路径判成 unresolvable（写入会 mkdir -p）。
  let probe = parent
  while (true) {
    if (existsSync(probe)) break
    const up = dirname(probe)
    if (up === probe) break
    probe = up
  }
  const parentReal = realpathOrUndefined(probe)
  if (parentReal === undefined) {
    return { ok: false, code: 'outside-workspace', message: `目标目录的上级不存在或不可访问（${probe}）` }
  }
  if (!insideRoot(root, parentReal) && parentReal !== root) {
    return { ok: false, code: 'outside-workspace', message: '父目录 realpath 越出任务工作区（疑似符号链接逃逸）' }
  }
  let exists = false
  let lstat
  try {
    lstat = lstatSync(lexicalTarget)
    exists = true
  } catch {
    exists = false
  }
  if (exists && lstat !== undefined) {
    if (lstat.isSymbolicLink()) {
      return { ok: false, code: 'outside-workspace', message: '目标是符号链接：不写入（防链接逃逸）' }
    }
    const targetReal = realpathOrUndefined(lexicalTarget)
    if (targetReal === undefined) {
      return { ok: false, code: 'unreadable', message: '目标文件不可访问' }
    }
    if (!insideRoot(root, targetReal)) {
      return { ok: false, code: 'outside-workspace', message: '目标 realpath 越出任务工作区（疑似符号链接逃逸）' }
    }
    const relative = targetReal.slice(root.length + 1).replace(/\\/gu, '/')
    if (isSensitiveRelativePath(relative)) {
      return { ok: false, code: 'sensitive-path', message: '敏感文件（.env / 密钥 / token / 凭证模式）不开放写入' }
    }
    return { ok: true, absolute: targetReal, relative, root, exists: true }
  }
  return { ok: true, absolute: lexicalTarget, relative: path, root, exists: false }
}

function sha256Of(buffer: Uint8Array | string): string {
  return createHash('sha256').update(buffer).digest('hex')
}

function looksTextual(relative: string, head: Uint8Array): boolean {
  for (const byte of head) {
    if (byte === 0) return false
  }
  const extension = extname(relative).toLowerCase()
  if (TEXTUAL_EXTENSIONS.has(extension)) return true
  // 未知扩展名：无 NUL 且能按 UTF-8 解出（非法替换字符比例低）就当文本。
  const text = Buffer.from(head).toString('utf8')
  return !text.includes('\uFFFD')
}

function decodeText(buffer: Uint8Array): { text: string; truncated: boolean } {
  const slice = buffer.byteLength > PINNED_WRITE_BEFORE_MAX_BYTES
    ? buffer.subarray(0, PINNED_WRITE_BEFORE_MAX_BYTES)
    : buffer
  return { text: Buffer.from(slice).toString('utf8'), truncated: buffer.byteLength > slice.byteLength }
}

/**
 * 提交前检查：真实 stat / sha / 文本预览。**不读前端列表**、不猜。
 *
 * 已存在的二进制 / 超大文件不会伪造「空文件」：`readable:false` + 原因，
 * 前端据此要求「确认覆盖且明示旧文不可读」，diff 卡显示「缺少旧版本」。
 */
export function inspectPinnedTarget(workspaceRoot: string, rawPath: string): PinnedFileInspect {
  const resolved = resolvePinnedTarget(workspaceRoot, rawPath)
  if (!resolved.ok) return { kind: 'unresolvable', code: resolved.code, message: resolved.message }
  if (!resolved.exists) return { kind: 'absent' }
  let size: number
  let mtime: number
  try {
    const stat = statSync(resolved.absolute)
    if (!stat.isFile()) {
      return { kind: 'unresolvable', code: 'not-a-file', message: '目标路径不是普通文件（可能是目录）' }
    }
    size = stat.size
    mtime = stat.mtimeMs
  } catch {
    return { kind: 'unresolvable', code: 'unreadable', message: '无法读取目标文件的元信息（权限或文件已消失）' }
  }
  if (size > PINNED_INSPECT_MAX_BYTES) {
    return {
      kind: 'unresolvable',
      code: 'too-large',
      message: `目标文件 ${String(size)} 字节，超过可检查上限 ${String(PINNED_INSPECT_MAX_BYTES)} 字节：无法确认版本，不能安全覆盖`,
    }
  }
  let bytes: Buffer
  try {
    bytes = readFileSync(resolved.absolute)
  } catch {
    return { kind: 'unresolvable', code: 'unreadable', message: '无法读取目标文件内容（权限不足）' }
  }
  const sha256 = sha256Of(bytes)
  const head = bytes.subarray(0, SNIFF_BYTES)
  if (!looksTextual(resolved.relative, head)) {
    return {
      kind: 'existing',
      sha256,
      bytes: size,
      mtime,
      readable: false,
      unreadableReason: '不是文本文件（二进制内容）：覆盖后无法对照旧内容',
    }
  }
  const decoded = decodeText(bytes)
  return {
    kind: 'existing',
    sha256,
    bytes: size,
    mtime,
    readable: true,
    text: { content: decoded.text, truncated: decoded.truncated },
  }
}

/**
 * 带前置条件的写入（唯一执行点）。
 *
 * 失败语义（全部磁盘不动）：
 * - `createIfAbsent` + 已存在 → `already-exists`（附当前 sha/bytes）；
 * - `replaceIfVersion` + 当前 sha ≠ 用户确认版本 → `version-stale`（附当前 sha/bytes）；
 * - 空内容覆盖非空旧文件 = 清空 → `empty-content-clears-file`（授权写入走对话，不在表单里）。
 */
export function writePinnedFile(input: {
  workspaceRoot: string
  path: string
  content: string
  intent: PinnedWriteIntent
  expectedSha256?: string | undefined
}): PinnedWriteOutcome {
  if (input.content.length > PINNED_WRITE_MAX_CONTENT_CHARS) {
    return {
      ok: false,
      rejection: 'content-too-large',
      message: `内容超过 ${String(PINNED_WRITE_MAX_CONTENT_CHARS)} 字符上限（收到 ${String(input.content.length)}）`,
    }
  }
  const resolved = resolvePinnedTarget(input.workspaceRoot, input.path)
  if (!resolved.ok) {
    return {
      ok: false,
      rejection: resolved.code === 'invalid-path' || resolved.code === 'outside-workspace' || resolved.code === 'sensitive-path' || resolved.code === 'unreadable'
        ? resolved.code
        : 'invalid-path',
      message: resolved.message,
    }
  }
  if (input.intent === 'replaceIfVersion' && (input.expectedSha256 === undefined || input.expectedSha256.trim().length === 0)) {
    return { ok: false, rejection: 'missing-expected-version', message: '覆盖写入必须带用户确认时看到的版本（sha256）' }
  }
  const current = readCurrent(resolved.absolute)
  if (input.intent === 'createIfAbsent') {
    if (current !== null) {
      return {
        ok: false,
        conflict: 'already-exists',
        currentSha256: current.sha256,
        currentBytes: current.bytes,
        message: `目标文件已存在（写入前复核发现 ${String(current.bytes)} 字节）：没有覆盖；如需覆盖请重新检查并确认版本`,
      }
    }
    try {
      createExclusive(resolved.absolute, input.content)
    } catch (error) {
      const code = (error as { code?: unknown }).code
      if (code === 'EEXIST') {
        const raced = readCurrent(resolved.absolute)
        return {
          ok: false,
          conflict: 'already-exists',
          currentSha256: raced?.sha256 ?? null,
          currentBytes: raced?.bytes ?? 0,
          message: '目标文件在写入瞬间被别人创建了：本次没有覆盖（请重新检查后决定）',
        }
      }
      return { ok: false, rejection: 'io-error', message: `创建文件失败：${errorText(error)}` }
    }
    return {
      ok: true,
      change: 'created',
      absolute: resolved.absolute,
      relative: resolved.relative,
      before: null,
      beforeReason: '文件原本不存在（新建）',
      afterSha256: sha256Of(input.content),
      bytes: Buffer.byteLength(input.content, 'utf8'),
    }
  }

  // replaceIfVersion：写前复算 + 临时文件 + rename（原子提交）。
  if (current === null) {
    return {
      ok: false,
      conflict: 'version-stale',
      currentSha256: null,
      currentBytes: 0,
      message: '用户确认过的旧文件已不存在（可能被删除 / 改名）：没有写入；请重新检查',
    }
  }
  if (current.sha256 !== input.expectedSha256) {
    return {
      ok: false,
      conflict: 'version-stale',
      currentSha256: current.sha256,
      currentBytes: current.bytes,
      message: `文件在你确认之后被改过（确认版本 ${String(input.expectedSha256).slice(0, 12)}…，当前 ${current.sha256.slice(0, 12)}…）：没有覆盖，外部内容保留`,
    }
  }
  const beforeText = current.textBytes === null
    ? null
    : decodeText(current.textBytes)
  if (isClearing(beforeText?.text ?? null, input.content, current)) {
    return {
      ok: false,
      rejection: 'empty-content-clears-file',
      message: '空内容覆盖非空旧文件 = 清空：清空属于授权写入，请在对话里让助手执行并授权；表单不会替你做这一步',
    }
  }
  try {
    replaceAtomic(resolved.absolute, input.content, current.mode)
  } catch (error) {
    return { ok: false, rejection: 'io-error', message: `覆盖写入失败：${errorText(error)}` }
  }
  const after = sha256Of(input.content)
  return {
    ok: true,
    change: 'overwritten',
    absolute: resolved.absolute,
    relative: resolved.relative,
    before: beforeText === null
      ? null
      : { text: beforeText.text, sha256: current.sha256, bytes: current.bytes, truncated: beforeText.truncated },
    ...(beforeText === null ? { beforeReason: '旧文不是文本文件：只回传 sha 与字节数，无法对照内容' } : {}),
    afterSha256: after,
    bytes: Buffer.byteLength(input.content, 'utf8'),
  }
}

interface CurrentFileFacts {
  sha256: string
  bytes: number
  mode: number
  textBytes: Buffer | null
}

function readCurrent(absolute: string): CurrentFileFacts | null {
  let stat
  try {
    stat = statSync(absolute)
  } catch {
    return null
  }
  if (!stat.isFile()) return null
  let bytes: Buffer
  try {
    bytes = readFileSync(absolute)
  } catch {
    return null
  }
  const head = bytes.subarray(0, SNIFF_BYTES)
  return {
    sha256: sha256Of(bytes),
    bytes: stat.size,
    mode: stat.mode & 0o777,
    textBytes: looksTextual(absolute.split(sep).at(-1) ?? absolute, head) ? bytes : null,
  }
}

function isClearing(beforeText: string | null, content: string, current: CurrentFileFacts | null): boolean {
  if (content.length !== 0) return false
  if (current === null) return false
  if (current.bytes === 0) return false
  // 旧文可读：只有旧文确实非空才算清空；旧文不可读但字节非 0 同样按清空处理（更保守）。
  return beforeText === null ? true : beforeText.length > 0
}

/** 临时兄弟文件唯一名（与 dsh-atomic-write 同形态：随机后缀 + `.tmp`）。 */
function tempSiblingOf(absolute: string): string {
  return `${absolute}.${randomBytes(6).toString('hex')}.tmp`
}

function createExclusive(absolute: string, content: string): void {
  mkdirSync(dirname(absolute), { recursive: true })
  const temp = tempSiblingOf(absolute)
  try {
    const fd = openSync(temp, 'wx', 0o644)
    try {
      writeSync(fd, content)
    } finally {
      closeSync(fd)
    }
    // 排他创建：link 在目标已存在时返回 EEXIST，绝不会覆盖别人的文件。
    linkSync(temp, absolute)
  } finally {
    try {
      unlinkSync(temp)
    } catch {
      // 临时文件已被清掉 / 从未创建：无残留。
    }
  }
}

function replaceAtomic(absolute: string, content: string, mode: number): void {
  mkdirSync(dirname(absolute), { recursive: true })
  const temp = tempSiblingOf(absolute)
  try {
    const fd = openSync(temp, 'wx', mode === 0 ? 0o644 : mode)
    try {
      writeSync(fd, content)
    } finally {
      closeSync(fd)
    }
    renameSync(temp, absolute)
  } catch (error) {
    try {
      rmSync(temp, { force: true })
    } catch {
      // 清理失败不掩盖原始错误。
    }
    throw error
  }
}

/** 旧文对照基线：写前读到的完整文本（hashes 与写入校验共用同一份字节）。 */
export function readPinnedBeforeText(absolute: string): PinnedWriteBeforeView | null {
  let bytes: Buffer
  try {
    bytes = readFileSync(absolute)
  } catch {
    return null
  }
  const head = bytes.subarray(0, SNIFF_BYTES)
  if (!looksTextual(absolute, head)) return null
  const decoded = decodeText(bytes)
  return { text: decoded.text, sha256: sha256Of(bytes), bytes: bytes.byteLength, truncated: decoded.truncated }
}

/** 供调用方复算版本（inspect 的 sha 与写入校验同一实现）。 */
export function sha256FileHex(absolute: string): string | null {
  try {
    return sha256Of(readFileSync(absolute))
  } catch {
    return null
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
