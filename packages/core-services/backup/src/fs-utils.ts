import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs'
import type { Dirent } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { toPosixPath } from './layout.ts'

/**
 * 文件层小工具：**只用 node:fs**，不引第三方依赖（任务卡 §3 末条）。
 *
 * 三个刻意的实现选择：
 * 1. 复制与 sha256 **同一趟完成**（`copyFileWithHash`）——清单里的哈希描述的就是
 *    快照目录里那份字节，不是「源文件此刻」的字节；
 * 2. 大文件按 1 MiB 分块，不把整份产物读进内存（工作区可能有几百 MB 的构建产物）；
 * 3. 目录遍历**跳过符号链接**：备份不该顺着链接跑出工作区，也不该把链接目标的内容
 *    伪装成工作区产物。
 */

const CHUNK = 1024 * 1024

export interface CopiedFile {
  bytes: number
  sha256: string
}

export function sha256File(path: string): string {
  const hash = createHash('sha256')
  const fd = openSync(path, 'r')
  try {
    const buffer = Buffer.allocUnsafe(CHUNK)
    let offset = 0
    for (;;) {
      const read = readSync(fd, buffer, 0, CHUNK, offset)
      if (read <= 0) break
      hash.update(buffer.subarray(0, read))
      offset += read
    }
  } finally {
    closeSync(fd)
  }
  return hash.digest('hex')
}

/** 复制并同时算哈希；返回的 bytes 是**实际写入**的字节数。 */
export function copyFileWithHash(from: string, to: string, mode: 'w' | 'wx' = 'w'): CopiedFile {
  const hash = createHash('sha256')
  const source = openSync(from, 'r')
  try {
    const target = openSync(to, mode, 0o600)
    try {
      const buffer = Buffer.allocUnsafe(CHUNK)
      let bytes = 0
      for (;;) {
        const read = readSync(source, buffer, 0, CHUNK, bytes)
        if (read <= 0) break
        hash.update(buffer.subarray(0, read))
        let written = 0
        while (written < read) {
          written += writeSync(target, buffer, written, read - written)
        }
        bytes += read
      }
      return { bytes, sha256: hash.digest('hex') }
    } finally {
      closeSync(target)
    }
  } finally {
    closeSync(source)
  }
}

export function ensureDir(path: string): void {
  mkdirSync(path, { recursive: true })
}

/** 删除目录树；失败不抛（清理是尽力而为，真正的错误在调用处已经报过）。 */
export function removeTree(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true })
  } catch {
    // 半成品目录删不掉不掩盖原始错误：调用方保留第一现场。
  }
}

/**
 * 凭证类文件过滤（任务卡默认假设 3：安全默认 = 不进备份集）。
 *
 * 规则按**文件名**与**路径片段**判定，不看内容：
 * - 明确名单：`credentials.yaml` / `credentials.yml` / `relay.env` / `phone-password.txt`
 *   / `id_rsa` / `id_ed25519` / `id_ecdsa` / `.netrc` / `.npmrc`；
 * - 路径含 `keychain`（大小写不敏感）；
 * - 后缀 `.key` / `.pem` / `.p12` / `.pfx` / `.kdbx`（私钥与密钥库）。
 *
 * 命中的相对路径会写进 manifest 的 `excluded`（只见路径、不见内容），
 * 用户能一眼看出「哪些东西没进备份」，而不是靠猜。
 */
const CREDENTIAL_BASENAMES = new Set([
  'credentials.yaml',
  'credentials.yml',
  'relay.env',
  'phone-password.txt',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  '.netrc',
  '.npmrc',
  'mcp-servers.json',
  'vapid-keys.json',
  'search-provider.json',
  'connector-secrets.json',
  'channel-secrets.json',
  'connector-credentials.json',
])
const CREDENTIAL_SUFFIXES = ['.key', '.pem', '.p12', '.pfx', '.kdbx']

export function isCredentialPath(relativePath: string): boolean {
  const posix = toPosixPath(relativePath).toLowerCase()
  const name = basename(posix)
  if (CREDENTIAL_BASENAMES.has(name)) return true
  if (posix.split('/').some((segment) => segment.includes('keychain'))) return true
  // P3-4：`.env` 系列（`.env` / `.env.local` / `api.env`）常放密钥，默认不进备份。
  if (name === '.env' || name.startsWith('.env.') || name.endsWith('.env')) return true
  return CREDENTIAL_SUFFIXES.some((suffix) => name.endsWith(suffix))
}

const CONTENT_SNIFF_BYTES = 8 * 1024

export function isCredentialContent(absolutePath: string): boolean {
  let fd: number | undefined
  try {
    fd = openSync(absolutePath, 'r')
    const buffer = Buffer.allocUnsafe(CONTENT_SNIFF_BYTES)
    const read = readSync(fd, buffer, 0, CONTENT_SNIFF_BYTES, 0)
    if (read <= 0) return false
    const bytes = buffer.subarray(0, read)
    if (bytes.includes(0)) return false
    const text = bytes.toString('utf8')
    if (text.includes('-----BEGIN') && /-----BEGIN [^-]*PRIVATE KEY-----/u.test(text)) return true
    if (/\bsk-[A-Za-z0-9_-]{16,}\b/u.test(text)) return true
    if (/\bAKIA[0-9A-Z]{16}\b/u.test(text)) return true
    if (/\bgh[pousr]_[A-Za-z0-9]{20,}\b/u.test(text)) return true
    return /\b(?:api[_-]?key|secret|token|password)["']?\s*[:=]\s*["']?[A-Za-z0-9_\-./+]{16,}/iu.test(text)
  } catch {
    // 读不了的文件不因为嗅探失败被排除：路径规则仍然生效，复制阶段会如实报错。
    return false
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

export interface WalkResult {
  /** 相对路径（POSIX 分隔符），按字典序稳定输出。 */
  files: string[]
  /** 被凭证规则跳过的相对路径。 */
  excluded: string[]
  /** 被跳过的符号链接（不跟进去，避免跑出工作区）。 */
  skippedLinks: string[]
  /** 读不进去的子目录（P3-6：不能静默丢，调用方要记进 manifest.missing）。 */
  unreadable: string[]
}

/** 递归列文件（不含目录本身）；符号链接不跟随也不复制。 */
export function walkFiles(root: string, options?: { skipDirs?: ReadonlyArray<string> }): WalkResult {
  const skip = new Set(options?.skipDirs)
  const files: string[] = []
  const excluded: string[] = []
  const skippedLinks: string[] = []
  const unreadable: string[] = []

  const visit = (absolute: string, relativeToRoot: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(absolute, { withFileTypes: true }) as Dirent[]
    } catch {
      if (relativeToRoot !== '') unreadable.push(toPosixPath(relativeToRoot))
      return
    }
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      const childAbsolute = join(absolute, entry.name)
      const childRelative = relativeToRoot === '' ? entry.name : `${relativeToRoot}${sep}${entry.name}`
      const posix = toPosixPath(childRelative)
      if (entry.isDirectory() && skip.has(entry.name)) continue
      if (isCredentialPath(posix)) {
        excluded.push(posix)
        continue
      }
      if (entry.isSymbolicLink()) {
        skippedLinks.push(posix)
        continue
      }
      if (entry.isDirectory()) {
        visit(childAbsolute, childRelative)
        continue
      }
      if (entry.isFile()) {
        // 路径规则没命中时再看内容：文件名无害但正文里可能写着 key。
        if (isCredentialContent(childAbsolute)) {
          excluded.push(posix)
          continue
        }
        files.push(posix)
      }
    }
  }

  if (lstatSync(root, { throwIfNoEntry: false })?.isSymbolicLink()) skippedLinks.push('.')
  else visit(root, '')
  files.sort((left, right) => left.localeCompare(right))
  unreadable.sort((left, right) => left.localeCompare(right))
  return { files, excluded, skippedLinks, unreadable }
}

/** 递归列**所有**文件（不套凭证过滤；校验「有没有多余文件」时必须看全）。 */
export function listAllFilesRaw(root: string): string[] {
  const files: string[] = []
  const visit = (absolute: string, relativeToRoot: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(absolute, { withFileTypes: true }) as Dirent[]
    } catch {
      return
    }
    for (const entry of entries) {
      const childAbsolute = join(absolute, entry.name)
      const childRelative = relativeToRoot === '' ? entry.name : `${relativeToRoot}${sep}${entry.name}`
      if (entry.isDirectory()) {
        visit(childAbsolute, childRelative)
        continue
      }
      if (entry.isFile()) files.push(toPosixPath(childRelative))
    }
  }
  visit(root, '')
  return files.sort((left, right) => left.localeCompare(right))
}

/** child 是否落在 parent 目录内（用于拒绝「把输出写进快照自己」这类自指操作）。 */
export function isInsideParent(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child))
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)
}

/** 校验一个 manifest 相对路径没有逃出快照目录（拒绝 `..` / 绝对路径）。 */
export function isSafeRelativePath(value: string): boolean {
  if (value.length === 0) return false
  if (value.startsWith('/') || value.startsWith('\\')) return false
  if (/^[A-Za-z]:/u.test(value)) return false
  const segments = value.split('/')
  return segments.every((segment) => segment !== '..' && segment !== '' && segment !== '.')
}

export function relativePosix(root: string, absolute: string): string {
  return toPosixPath(relative(root, absolute))
}

export function fileExists(path: string): boolean {
  return existsSync(path)
}
