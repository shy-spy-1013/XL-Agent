import { createElement } from 'react'

/**
 * 外壳与导航用的线性图标（内联 SVG，零外部资源 / 零图标包依赖）。
 *
 * 为什么是 `.ts` + createElement：`shell/presentational.ts` 特意不用 JSX，
 * 让 Node 侧外壳渲染测试不依赖根 tsconfig 的 jsx 开关；图标同口径。
 * 风格：24 视窗、1.6 描边、随 currentColor（激活态由父级文字色决定）。
 */

type Child = ReturnType<typeof createElement>

function svg(className: string, children: Child[]): Child {
  return createElement(
    'svg',
    {
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.6,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      className,
      'aria-hidden': 'true',
    },
    ...children,
  )
}

const path = (d: string) => createElement('path', { d })
const circle = (cx: number, cy: number, r: number) => createElement('circle', { cx, cy, r })
const line = (x1: number, y1: number, x2: number, y2: number) => createElement('line', { x1, y1, x2, y2 })
const rect = (x: number, y: number, width: number, height: number, rx = 2) =>
  createElement('rect', { x, y, width, height, rx })

export type ShellIconName =
  | 'conversation'
  | 'search'
  | 'board'
  | 'task'
  | 'session'
  | 'decision'
  | 'automation'
  | 'daily'
  | 'memory'
  | 'knowledge'
  | 'data'
  | 'agent'
  | 'config'
  | 'settings'
  | 'spark'
  | 'chevron-left'
  | 'chevron-right'
  | 'panel'
  | 'sun'
  | 'camera'
  | 'image'
  | 'copy'
  | 'edit'
  | 'assistant'
  | 'plus'
  | 'pin'
  | 'archive'
  | 'restore'
  | 'close'
  | 'check'
  | 'menu'
  | 'sidebar'
  | 'sidebar-close'
  | 'compose'
  | 'moon'
  | 'chevron-down'
  | 'arrow-up'
  | 'arrow-up-right'
  | 'sliders'
  | 'grid'
  | 'stop'
  | 'trash'
  | 'more-vertical'
  | 'alert'

/** 一级导航 id（与 modules 的 moduleId / settings）到图标的唯一映射。 */
export function shellIcon(name: ShellIconName | string, className = 'h-4 w-4'): Child {
  switch (name) {
    case 'conversation':
      return svg(className, [path('M21 15a2 2 0 0 1-2 2H8l-4 4V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2z')])
    case 'search':
      return svg(className, [circle(11, 11, 7), line(20, 20, 16.2, 16.2)])
    case 'board':
      return svg(className, [rect(3, 5, 4.5, 14), rect(9.75, 5, 4.5, 9), rect(16.5, 5, 4.5, 12)])
    case 'task':
      return svg(className, [path('M16 18l6-6-6-6'), path('M8 6l-6 6 6 6')])
    case 'session':
      return svg(className, [
        path('M3 12a9 9 0 1 0 3-6.7L3 8'),
        path('M3 3v5h5'),
        path('M12 7v5l3.5 2'),
      ])
    case 'decision':
      return svg(className, [
        path('M12 3v18'),
        path('M5 7h14'),
        path('M4 7l-3 6h6z'),
        path('M20 7l-3 6h6z'),
        path('M8 21h8'),
      ])
    case 'daily':
      return svg(className, [rect(4, 3, 16, 18, 3), path('m8 9 1.5 1.5L12 7.5M8 15h8M15 9h1')])
    case 'automation':
      return svg(className, [circle(12, 12, 8.5), path('M12 7v5l3 2')])
    case 'memory':
      return svg(className, [
        path('M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z'),
        path('M19 15l.9 2.1 2.1.9-2.1.9L19 21l-.9-2.1-2.1-.9 2.1-.9z'),
      ])
    case 'knowledge':
      return svg(className, [
        path('M4 4.5A2.5 2.5 0 0 1 6.5 2H20v17H6.5a2.5 2.5 0 0 0-2.5 2.5z'),
        path('M4 4.5v17'),
        path('M8 6.5h8'),
      ])
    case 'data':
      return svg(className, [
        createElement('ellipse', { cx: 12, cy: 5.5, rx: 7.5, ry: 3 }),
        path('M4.5 5.5v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6'),
        path('M4.5 11.5v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6'),
      ])
    case 'agent':
      return svg(className, [
        path('M9 3v4'),
        path('M15 3v4'),
        path('M6 7h12v6a6 6 0 0 1-12 0z'),
        path('M12 19v2'),
      ])
    case 'config':
      return svg(className, [
        line(4, 6, 20, 6),
        line(4, 12, 20, 12),
        line(4, 18, 20, 18),
        circle(9, 6, 2),
        circle(15, 12, 2),
        circle(7, 18, 2),
      ])
    case 'settings':
      return svg(className, [
        circle(12, 12, 3.2),
        path('M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.6 19.4a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 8.6a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 .6 1 1.7 1.7 0 0 0 1.1.4H15a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9c.15.3.36.57.6.8'),
      ])
    case 'spark':
      return svg(className, [
        path('M12 2.5l2.4 6.1 6.1 2.4-6.1 2.4L12 19.5l-2.4-6.1L3.5 11l6.1-2.4z'),
      ])
    case 'chevron-left':
      return svg(className, [path('M15 18l-6-6 6-6')])
    case 'chevron-right':
      return svg(className, [path('M9 18l6-6-6-6')])
    case 'panel':
      return svg(className, [rect(3, 4, 18, 16), line(15, 4, 15, 20)])
    case 'sun':
      return svg(className, [
        circle(12, 12, 4),
        line(12, 2.5, 12, 5),
        line(12, 19, 12, 21.5),
        line(2.5, 12, 5, 12),
        line(19, 12, 21.5, 12),
        line(5.3, 5.3, 7.1, 7.1),
        line(16.9, 16.9, 18.7, 18.7),
        line(18.7, 5.3, 16.9, 7.1),
        line(7.1, 16.9, 5.3, 18.7),
      ])
    case 'camera':
      return svg(className, [
        path('M9 6l1.5-2h3L15 6'),
        rect(3, 6, 18, 14, 3),
        circle(12, 13, 4),
        circle(18, 10, 0.8),
      ])
    case 'image':
      return svg(className, [
        rect(3, 4, 18, 16, 2.5),
        circle(9, 10, 1.6),
        path('M21 15.5l-5-5-9 9.5'),
      ])
    case 'copy':
      return svg(className, [
        rect(8, 8, 12, 12, 2),
        path('M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2'),
      ])
    case 'edit':
      return svg(className, [
        path('M17 3.5a2.7 2.7 0 0 1 3.8 3.8L8 20.1 3 21.5l1.4-5z'),
        line(14.5, 6, 18, 9.5),
      ])
    case 'assistant':
      return svg(className, [
        rect(3.5, 3.5, 17, 17, 5),
        path('M12 7.5l1.2 3.3 3.3 1.2-3.3 1.2L12 16.5l-1.2-3.3L7.5 12l3.3-1.2z'),
      ])
    case 'plus':
      return svg(className, [line(12, 5, 12, 19), line(5, 12, 19, 12)])
    case 'pin':
      return svg(className, [
        path('M12 15v7'),
        path('M8.5 3h7v7.2l2.3 1.9a1 1 0 0 1-.65 1.9h-10.3a1 1 0 0 1-.65-1.9L8.5 10.2z'),
      ])
    case 'archive':
      return svg(className, [
        rect(3, 3, 18, 5, 2),
        path('M5 8v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8'),
        line(10, 12, 14, 12),
      ])
    case 'restore':
      return svg(className, [
        path('M3 12a9 9 0 1 0 3-6.7L3 8'),
        path('M3 3v5h5'),
      ])
    case 'close':
      return svg(className, [line(6, 6, 18, 18), line(18, 6, 6, 18)])
    case 'check':
      return svg(className, [path('M20 6L9 17l-5-5')])
    case 'menu':
      return svg(className, [line(4, 7, 20, 7), line(4, 12, 20, 12), line(4, 17, 20, 17)])
    case 'sidebar':
      return svg(className, [rect(3, 3, 18, 18, 2), line(9, 3, 9, 21)])
    case 'sidebar-close':
      return svg(className, [rect(3, 3, 18, 18, 2), line(9, 3, 9, 21), path('M16 15l-3-3 3-3')])
    case 'compose':
      return svg(className, [
        path('M12 20h9'),
        path('M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z'),
      ])
    case 'moon':
      return svg(className, [path('M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z')])
    case 'chevron-down':
      return svg(className, [path('M6 9l6 6 6-6')])
    case 'arrow-up':
      return svg(className, [path('M5 12l7-7 7 7'), line(12, 19, 12, 5)])
    case 'arrow-up-right':
      return svg(className, [path('M7 7h10v10'), line(7, 17, 17, 7)])
    case 'sliders':
      return svg(className, [
        line(21, 4, 14, 4),
        line(10, 4, 3, 4),
        line(21, 12, 12, 12),
        line(8, 12, 3, 12),
        line(21, 20, 16, 20),
        line(12, 20, 3, 20),
        line(14, 2, 14, 6),
        line(8, 10, 8, 14),
        line(16, 18, 16, 22),
      ])
    case 'cost':
      return svg(className, [
        path('M3 3v18h18'),
        path('M7 15l4-4 3 3 5-6'),
      ])
    case 'grid':
      return svg(className, [
        rect(3, 3, 7, 7, 1),
        rect(14, 3, 7, 7, 1),
        rect(14, 14, 7, 7, 1),
        rect(3, 14, 7, 7, 1),
      ])
    case 'stop':
      return svg(className, [rect(6.5, 6.5, 11, 11, 2)])
    case 'trash':
      return svg(className, [
        path('M3 6h18'),
        path('M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6'),
        path('M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2'),
      ])
    case 'more-vertical':
      return svg(className, [
        createElement('circle', { cx: 12, cy: 5, r: 1.25, fill: 'currentColor' }),
        createElement('circle', { cx: 12, cy: 12, r: 1.25, fill: 'currentColor' }),
        createElement('circle', { cx: 12, cy: 19, r: 1.25, fill: 'currentColor' }),
      ])
    case 'alert':
      return svg(className, [
        circle(12, 12, 9),
        line(12, 8, 12, 12.5),
        createElement('circle', { cx: 12, cy: 16, r: 0.75, fill: 'currentColor' }),
      ])
    default:
      return svg(className, [circle(12, 12, 4)])
  }
}

/** 品牌标记：近黑底 + 白色四角星（主流浅色对话壳的主按钮色，与后端零耦合，纯装饰）。 */
export function BrandMark(className = 'h-7 w-7'): Child {
  return createElement(
    'span',
    {
      className:
        'inline-flex shrink-0 items-center justify-center rounded-lg bg-[#111113] text-white shadow-[0_0_0_1px_rgba(17,17,19,0.08)]',
      'aria-hidden': 'true',
    },
    shellIcon('spark', `${className} p-0.5`),
  )
}
