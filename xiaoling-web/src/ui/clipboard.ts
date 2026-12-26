/**
 * 复制到剪贴板：优先 `navigator.clipboard`，无权限 / 非安全上下文退回 `execCommand`。
 *
 * 不抛错、不谎报成功：两个通道都失败时返回 false，由调用方显示真实提示。
 * 这里是 UI 辅助，不决定「复制什么」——消息正文 / 代码块内容由调用方给原始文本。
 */
export async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // 继续走降级通道（部分浏览器在非聚焦文档 / 无权限时拒绝）。
    }
  }
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    area.setAttribute('readonly', '')
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}
