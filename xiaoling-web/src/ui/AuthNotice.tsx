import { useEffect, useState } from 'react'
import { retryConnection } from '../session.ts'

export function AuthNotice() {
  const [passcodeEnabled, setPasscodeEnabled] = useState(false)

  useEffect(() => {
    // 只有口令登录启用的页面才带上这个标记（服务端注入）；未启用时根本不发请求，
    // 避免既有部署多出一个 401/404 控制台噪音。
    if (typeof document === 'undefined' || document.querySelector('meta[name="xiaoling-passcode-login"]') === null) return
    let cancelled = false
    void fetch('/api/auth/status', { headers: { accept: 'application/json' }, cache: 'no-store' })
      .then(async (response) => (response.ok ? (await response.json()) as { passcodeEnabled?: unknown } : undefined))
      .then((status) => {
        if (!cancelled && status?.passcodeEnabled === true) setPasscodeEnabled(true)
      })
      .catch(() => {
        // 查询失败不打扰用户：保留原有「回终端重试」出口。
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (!passcodeEnabled) {
    return (
      <div
        data-testid="auth-notice"
        className="flex h-full flex-col items-center justify-center gap-4 bg-slate-100 px-6 text-center dark:bg-slate-950"
      >
        <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">需要重新鉴权</h1>
        <p className="max-w-md text-sm leading-relaxed text-slate-600 dark:text-slate-300">
          这个页面拿不到有效的浏览器 cookie 了。请回到运行 <code className="rounded bg-slate-200 px-1 py-0.5 text-xs dark:bg-slate-800">pnpm xiaoling</code> 的终端，
          用打印出来的带 token 的 URL 重新打开。
        </p>
        <button
          type="button"
          data-testid="auth-retry"
          onClick={() => retryConnection()}
          className="rounded-xl bg-[#111113] px-4 py-2 text-sm font-semibold text-white hover:bg-black"
        >
          我已在正确的 URL 上，重试
        </button>
      </div>
    )
  }

  return (
    <div
      data-testid="auth-notice"
      className="flex h-full flex-col items-center justify-center gap-4 bg-slate-100 px-6 text-center dark:bg-slate-950"
    >
      <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">需要重新登录</h1>
      <p className="max-w-md text-sm leading-relaxed text-slate-600 dark:text-slate-300">
        这台设备还没有有效的登录状态。点下方按钮输入访问口令即可继续；登录后 30 天内无需再次输入。
      </p>
      <div className="flex flex-col items-center gap-2 sm:flex-row">
        <button
          type="button"
          data-testid="auth-login"
          onClick={() => {
            window.location.assign('/login')
          }}
          className="rounded-xl bg-[#111113] px-4 py-2 text-sm font-semibold text-white hover:bg-black"
        >
          前往登录页
        </button>
        <button
          type="button"
          data-testid="auth-retry"
          onClick={() => retryConnection()}
          className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
        >
          刷新重连
        </button>
      </div>
    </div>
  )
}
