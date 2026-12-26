import { useEffect, useState } from 'react'
import { XiaolingLogo } from './XiaolingLogo.tsx'

export const WELCOME_DISMISSED_STORAGE_KEY = 'xiaoling.welcome_dismissed.version'

const WELCOME_CONTENT = {
  badge: '全新升级',
  title: '欢迎使用全新的晓灵',
  intro: '新网址已经启用，聊天方式也顺手了很多，欢迎大家随时回来聊。',
  domainTitle: '已启用新网址',
  copyTitle: '点击复制网址',
  copied: '已复制网址',
  domainHint: '以后直接用这个网址打开就行，记得更新书签，也可以添加到手机桌面像 App 一样打开。',
  featuresTitle: '现在用起来更像你的随身助手',
  items: [
    {
      title: '想到什么直接连发，像微信聊天一样',
      body: '不用再反复新建对话，也不用等上一句打完。一条对话一直聊下去，随时接着补充，晓灵会看完一起回你。',
    },
    {
      title: '麻烦事交代就去办，中间随便聊别的',
      body: '查资料、做对比、整理文档这些费时间的活，说一声晓灵就去后台忙。中间你想聊别的随时聊，想改方向直接补一句，办好后会自动把结果送回来。',
    },
    {
      title: '哪台设备问的，就在哪台提醒你',
      body: '开启推送后，事办好或定好闹钟会及时通知你；在一台设备上点过「知道了」，另一台会自动消掉。晚上默认免打扰，不打扰休息。',
    },
    {
      title: '直接在微信里聊，还能连邮箱和网盘',
      body: '在「设置 → 微信助手」扫码绑定后，直接在微信里就能接着主对话聊、发图传文档、收提醒和文件；「设置 → 账户连接」里还可以接入你自己的邮箱和坚果云网盘。',
    },
  ],
  dismiss: '不再显示',
  close: '关闭',
} as const

// 固定字段顺序，用 UTF-8 字节计算 FNV-1a 32 位指纹。
export function computeWelcomeContentVersion(): string {
  let hash = 0x811c9dc5
  for (const byte of new TextEncoder().encode(JSON.stringify(WELCOME_CONTENT))) {
    hash = Math.imul(hash ^ byte, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export const WELCOME_CONTENT_VERSION = computeWelcomeContentVersion()

const featureIcons = [
  'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z M8 10h8 M8 13h5',
  'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l3 2',
  'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9 M10.3 21a1.94 1.94 0 0 0 3.4 0',
  'M17 10a7 6 0 1 0-12 4l-1 3 4-1 M22 15a6 5 0 1 0-4 4.7L21 21l-1-2.5A5 5 0 0 0 22 15z M14 14h.1 M18 14h.1',
]

const sessionKey = 'xiaoling.welcome_closed.version'

function closeForSession() {
  try { window.sessionStorage.setItem(sessionKey, WELCOME_CONTENT_VERSION) } catch { /* 仅本次收起 */ }
}

export function shouldShowWelcomeModal(): boolean {
  if (typeof window === 'undefined') return false
  try {
    if (window.sessionStorage.getItem(sessionKey) === WELCOME_CONTENT_VERSION) return false
    if (window.localStorage.getItem(WELCOME_DISMISSED_STORAGE_KEY) === WELCOME_CONTENT_VERSION) return false
  } catch {
    return false
  }
  const params = new URLSearchParams(window.location.search)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
  return !local || params.get('welcomePreview') === '1'
}

/**
 * 生产环境升级欢迎弹窗（方案 A：进入主界面后弹出，覆盖免登录老朋友与新登录朋友）。
 * 文案只聊操作、交互和体感变化，零技术黑话。
 */
export function WelcomeUpgradeModal() {
  const content = WELCOME_CONTENT
  const location = typeof window === 'undefined' ? undefined : window.location
  const domain = location?.host || location?.origin || '当前网址'
  const [open, setOpen] = useState<boolean>(() => shouldShowWelcomeModal())
  const [copied, setCopied] = useState(false)

  const close = () => {
    closeForSession()
    setOpen(false)
  }

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  if (!open) return null

  const copyDomain = async () => {
    try {
      await navigator.clipboard.writeText(window.location.origin)
    } catch {
      // 无剪贴板权限时仍给出明确提示反馈
    }
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1800)
  }

  const dismissForever = () => {
    try {
      window.localStorage.setItem(WELCOME_DISMISSED_STORAGE_KEY, WELCOME_CONTENT_VERSION)
    } catch {
      // ignore storage quota errors
    }
    setOpen(false)
  }

  return (
    <div
      data-testid="welcome-upgrade-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="xiaoling-welcome-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) close()
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{
        backgroundColor: 'var(--xl-modal-backdrop)',
        backdropFilter: 'blur(4px)',
        WebkitBackdropFilter: 'blur(4px)',
      }}
    >
      <section
        className="xl-welcome a-surface a-border-strong max-h-[calc(100vh-32px)] w-full max-w-[468px] overflow-y-auto rounded-[20px] border p-6"
        style={{ boxShadow: 'var(--xl-modal-shadow)' }}
      >
        <header className="flex flex-col items-start gap-3">
          <div className="flex items-center gap-2.5">
            <XiaolingLogo className="h-9 w-9 rounded-[10px] shrink-0" testId="welcome-modal-logo" />
            <span className="a-surface-2 a-border a-text-2 inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium">
              {content.badge}
            </span>
          </div>
          <div>
            <h2 id="xiaoling-welcome-title" className="a-text text-xl font-semibold leading-snug tracking-tight">
              {content.title}
            </h2>
            <p className="a-text-2 mt-1.5 text-[13px] leading-relaxed">
              {content.intro}
            </p>
          </div>
        </header>

        {/* 已启用新网址 */}
        <div className="xl-welcome-domain a-surface-2 a-border mt-4 rounded-[14px] border px-3.5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <span className="a-text-2 text-xs font-medium">{content.domainTitle}</span>
            <button
              type="button"
              data-testid="welcome-copy-domain"
              onClick={() => { void copyDomain() }}
              className={copied
                ? 'inline-flex items-center gap-1.5 rounded-[10px] border px-2.5 py-1 text-xs font-medium transition-colors'
                : 'a-surface a-border-strong a-text inline-flex items-center gap-1.5 rounded-[10px] border px-2.5 py-1 font-mono text-xs font-medium transition-colors hover:opacity-85'}
              style={copied
                ? {
                    backgroundColor: 'var(--a-ok-bg)',
                    borderColor: 'var(--a-ok-border)',
                    color: 'var(--a-ok-text)',
                  }
                : undefined}
              title={content.copyTitle}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="9" y="9" width="13" height="13" rx="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
              <span>{copied ? content.copied : domain}</span>
            </button>
          </div>
          <p className="a-text-2 mt-2 text-xs leading-relaxed">
            {content.domainHint}
          </p>
        </div>

        {/* 第二件事：操作、交互与体验升级 */}
        <p className="a-text-3 mt-5 mb-3 text-xs font-medium">{content.featuresTitle}</p>
        <ul className="flex flex-col gap-3.5">
          {content.items.map(({ title, body }, index) => (
            <li key={title} className="flex items-start gap-3">
              <span className="a-surface-2 a-border a-text mt-0.5 inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[10px] border" aria-hidden="true">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d={featureIcons[index]} />
                </svg>
              </span>
              <div className="min-w-0 flex-1">
                <h3 className="a-text text-[13.5px] font-semibold leading-snug">{title}</h3>
                <p className="a-text-2 mt-0.5 text-xs leading-relaxed">
                  {body}
                </p>
              </div>
            </li>
          ))}
        </ul>

        <footer className="a-border mt-5 flex items-center justify-between gap-2.5 border-t pt-4">
          <button
            type="button"
            data-testid="welcome-dismiss-forever"
            onClick={dismissForever}
            className="a-text-2 a-hover min-h-10 rounded-[10px] px-3 text-[13px] font-medium whitespace-nowrap transition-colors"
          >
            {content.dismiss}
          </button>
          <button
            type="button"
            data-testid="welcome-close"
            onClick={close}
            className="a-primary min-h-10 min-w-[96px] rounded-[11px] px-5 text-[13px] font-medium whitespace-nowrap transition-opacity hover:opacity-85"
          >
            {content.close}
          </button>
        </footer>
      </section>
    </div>
  )
}
