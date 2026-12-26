import { createReadStream, createWriteStream, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import { sha256File } from './fs-utils.ts'
import { backupError } from './types.ts'

/**
 * 最小 ustar 打包器 + gzip（只用 `node:zlib` 与 `node:fs`，不引第三方依赖）。
 *
 * 为什么自己写：任务的硬约束是「打包用 node:zlib+tar 自实现或仅 node 内置」。
 * 只实现**我们自己会产生**的那部分 tar（普通文件 + 目录 + ustar 前缀），
 * 不做 GNU 长名/稀疏文件等扩展——名字超长直接报错（fail loud），
 * 而不是悄悄写出一个别人解不开的包。
 *
 * 兼容性：产物是标准 ustar + 单条 gzip 流，`tar -xzf` / `bsdtar` / `gnutar` 都能解。
 */

const BLOCK = 512
const NAME_MAX = 100
const PREFIX_MAX = 155

export interface ArchiveEntry {
  /** 归档内路径（POSIX 分隔符，含快照目录前缀）。 */
  name: string
  type: 'file' | 'dir'
  /** 文件源路径（dir 不需要）。 */
  path?: string
  /** 文件字节数（file 必填）。 */
  bytes?: number
  mode: number
  mtimeMs: number
}

/** 递归收集目录条目（目录 + 文件），名字带 `prefix/` 前缀。 */
export function collectArchiveEntries(root: string, prefix: string): ArchiveEntry[] {
  const entries: ArchiveEntry[] = []
  const visit = (absolute: string, name: string): void => {
    const stat = statSync(absolute)
    entries.push({
      name,
      type: 'dir',
      mode: 0o700,
      mtimeMs: stat.mtimeMs,
    })
    for (const entry of readdirSync(absolute, { withFileTypes: true })) {
      const childAbsolute = join(absolute, entry.name)
      const childName = `${name}/${entry.name}`
      if (entry.isDirectory()) {
        visit(childAbsolute, childName)
        continue
      }
      if (!entry.isFile()) continue
      const fileStat = statSync(childAbsolute)
      entries.push({
        name: childName,
        type: 'file',
        path: childAbsolute,
        bytes: fileStat.size,
        mode: 0o600,
        mtimeMs: fileStat.mtimeMs,
      })
    }
  }
  const rootStat = statSync(root)
  // 根目录自身以 `prefix/` 的名字入包（解包后得到 <snapshot_id>/...）。
  entries.push({ name: prefix, type: 'dir', mode: 0o700, mtimeMs: rootStat.mtimeMs })
  for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const childAbsolute = join(root, entry.name)
    const childName = `${prefix}/${entry.name}`
    if (entry.isDirectory()) {
      visit(childAbsolute, childName)
      continue
    }
    if (!entry.isFile()) continue
    const fileStat = statSync(childAbsolute)
    entries.push({
      name: childName,
      type: 'file',
      path: childAbsolute,
      bytes: fileStat.size,
      mode: 0o600,
      mtimeMs: fileStat.mtimeMs,
    })
  }
  return entries
}

function octal(value: number, width: number): string {
  const text = value.toString(8)
  if (text.length > width - 1) throw backupError('ARCHIVE_FIELD_OVERFLOW', `tar 字段溢出：${value}`)
  return `${text.padStart(width - 1, '0')}\0`
}

function splitName(name: string): { name: string; prefix: string } {
  const bytes = Buffer.byteLength(name, 'utf8')
  if (bytes <= NAME_MAX) return { name, prefix: '' }
  // ustar 前缀规则：在某个 '/' 处切成 prefix + name 两段，各不超限。
  for (let index = name.lastIndexOf('/'); index > 0; index = name.lastIndexOf('/', index - 1)) {
    const prefix = name.slice(0, index)
    const rest = name.slice(index + 1)
    if (Buffer.byteLength(rest, 'utf8') <= NAME_MAX && Buffer.byteLength(prefix, 'utf8') <= PREFIX_MAX) {
      return { name: rest, prefix }
    }
  }
  throw backupError('ARCHIVE_PATH_TOO_LONG', `归档路径过长（ustar 上限 name=100/prefix=155）：${name}`)
}

export function tarHeader(entry: ArchiveEntry): Buffer {
  const { name, prefix } = splitName(entry.name)
  const header = Buffer.alloc(BLOCK, 0)
  header.write(name, 0, 100, 'utf8')
  header.write(octal(entry.mode, 8), 100, 8, 'ascii')
  header.write(octal(0, 8), 108, 8, 'ascii')
  header.write(octal(0, 8), 116, 8, 'ascii')
  header.write(octal(entry.type === 'file' ? (entry.bytes ?? 0) : 0, 12), 124, 12, 'ascii')
  header.write(octal(Math.floor(entry.mtimeMs / 1000), 12), 136, 12, 'ascii')
  header.write('        ', 148, 8, 'ascii')
  header.write(entry.type === 'file' ? '0' : '5', 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  header.write(prefix, 345, 155, 'utf8')

  let checksum = 0
  for (const byte of header) checksum += byte
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
  return header
}

async function* tarChunks(entries: readonly ArchiveEntry[]): AsyncGenerator<Buffer> {
  for (const entry of entries) {
    yield tarHeader(entry)
    if (entry.type !== 'file' || entry.path === undefined) continue
    if ((entry.bytes ?? 0) > 0) {
      yield* createReadStream(entry.path, { highWaterMark: 1024 * 1024 })
    }
    const remainder = (entry.bytes ?? 0) % BLOCK
    if (remainder !== 0) yield Buffer.alloc(BLOCK - remainder, 0)
  }
  // tar 结束标记：两个全零块。
  yield Buffer.alloc(BLOCK * 2, 0)
}

/**
 * 写 `tar.gz`。父目录不存在会失败（不悄悄造目录——导出目标由调用方明确给出）。
 *
 * 返回归档的字节数与 sha256（把归档当成一份产物记账，便于回传核对）。
 */
export async function writeTarGz(
  target: string,
  entries: readonly ArchiveEntry[],
): Promise<{ bytes: number; sha256: string }> {
  const gzip = createGzip({ level: 9 })
  try {
    await pipeline(Readable.from(tarChunks(entries)), gzip, createWriteStream(target, { mode: 0o600 }))
    const stat = statSync(target)
    return { bytes: stat.size, sha256: sha256File(target) }
  } catch (error) {
    // P3-9：写到一半失败要清掉半截归档，否则下次导出会撞「目标已存在」，
    // 用户以为导出成功过（或以为磁盘上那份是可用的）。
    rmSync(target, { force: true })
    throw error
  }
}
