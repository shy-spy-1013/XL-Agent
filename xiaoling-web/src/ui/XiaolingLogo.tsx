import { useId } from 'react'

/**
 * 晓灵品牌 Logo · 方案 2「流光轨道」（Morning Orbit）。
 * 暖琥珀光球居中 + 前后两道斜倾轨道弧 + 随行微光；随浅色 / 深色主题自动翻转底色。
 */
export function XiaolingLogo(props: {
  readonly className?: string
  readonly testId?: string
}) {
  const rawId = useId()
  const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '')
  const bgId = `xl-orbit-bg-${safeId}`
  const amberId = `xl-orbit-amber-${safeId}`

  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      data-testid={props.testId ?? 'xiaoling-brand-logo'}
      className={props.className ?? 'h-7 w-7 rounded-[8px] shrink-0'}
    >
      <defs>
        <linearGradient id={bgId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="var(--xl-mark-bg-1)" />
          <stop offset="100%" stopColor="var(--xl-mark-bg-2)" />
        </linearGradient>
        <linearGradient id={amberId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--xl-mark-amber-1)" />
          <stop offset="100%" stopColor="var(--xl-mark-amber-2)" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" fill={`url(#${bgId})`} />
      <path
        d="M 16 40.5 C 14 34 21 25.5 33 21.5 C 39.5 19.3 45.5 19 49 20.5"
        stroke="var(--xl-mark-muted)"
        strokeWidth="3.4"
        strokeLinecap="round"
      />
      <path
        d="M 50.5 23.5 C 53.5 29.5 46 39 33 43.8 C 24 47.2 16 46 14 41.5"
        stroke="var(--xl-mark-fg)"
        strokeWidth="4.8"
        strokeLinecap="round"
      />
      <circle cx="31.5" cy="31.5" r="9.2" fill={`url(#${amberId})`} />
      <circle cx="48.5" cy="19.5" r="3.4" fill="var(--xl-mark-fg)" />
    </svg>
  )
}
