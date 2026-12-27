import { useLayoutEffect, useRef } from 'react'

const motionEnabled = () => typeof window !== 'undefined' &&
  !window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** 镜面只在图层上短暂扫过，切换期间保留顶栏、输入法和滚动操作。 */
export function reflectTheme(apply: () => void) {
  apply()
  if (!motionEnabled() || document.hidden) return
  document.querySelector('.theme-reflection')?.remove()
  const mirror = document.createElement('i')
  mirror.setAttribute('aria-hidden', 'true')
  mirror.className = 'theme-reflection'
  document.body.append(mirror)
  setTimeout(() => mirror.remove(), 540)
}

/** 只移动选中项底片，避免重挂载面板。宽度和跨行偏移取自当前布局。 */
export function useTabMotion(active: string | null) {
  const group = useRef<HTMLDivElement>(null)
  const previous = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const container = group.current
    const next = container?.querySelector<HTMLElement>('[role=tab][aria-selected=true]') ?? null
    const last = previous.current
    previous.current = next
    if (!container || !next || !last || next === last || !container.contains(last) || !motionEnabled()) return
    const a = last.getBoundingClientRect()
    const b = next.getBoundingClientRect()
    if (!a.width || !b.width || Math.abs(a.top - b.top) > 100) return
    next.style.setProperty('--tab-x', (a.left - b.left) + 'px')
    next.style.setProperty('--tab-y', (a.top - b.top) + 'px')
    next.style.setProperty('--tab-ratio', String(a.width / b.width))
    next.dataset.travelling = 'true'
    // 过渡中跨断点时原偏移量会失效，让底片直接归位。
    const clear = () => {
      delete next.dataset.travelling
      next.removeEventListener('animationend', clear)
      window.removeEventListener('resize', clear)
    }
    next.addEventListener('animationend', clear)
    window.addEventListener('resize', clear)
    return clear
  }, [active])
  return group
}
