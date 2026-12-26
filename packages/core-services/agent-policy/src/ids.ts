/**
 * 稳定 id（纯函数）：把一组字符串压成可复现的短 id。
 *
 * 为什么不用 `node:crypto`：本库要能在任何 JS 运行时里做纯投影（包括将来的前端预览），
 * 且 id 只用于去重 / 关联，不需要密码学强度。FNV-1a 64 位（BigInt）足够；
 * 同一组输入永远得到同一个 id，测试才能断言「同一建议不重复 / 旧建议可追溯」。
 */
export function stableId(prefix: string, parts: readonly string[]): string {
  const input = parts.join('\u0000')
  let hash = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  for (let index = 0; index < input.length; index += 1) {
    hash ^= BigInt(input.charCodeAt(index))
    hash = (hash * prime) & mask
  }
  return `${prefix}-${hash.toString(16).padStart(16, '0')}`
}
