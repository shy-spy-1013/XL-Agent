import { useState } from 'react'

/**
 * R1 · 技术码出口（错误卡 / 错误条的「技术细节」开关）。
 *
 * 背景（D1 / D6 审查项）：错误条正文只说人话，技术码（`error.code`）与原始错误原文
 * 以前只挂在 `title` 上——鼠标悬停能看，**键盘与触屏拿不到**（D6 已登记缺口）。
 *
 * 形态：**可聚焦的按钮开关**（`aria-expanded`），点开才把 code / 原文**挂进 DOM**：
 * - 鼠标：点「技术细节」；
 * - 键盘：Tab 聚焦（原生 button），Enter / Space 展开；
 * - 触屏：点同一入口。
 *
 * 纪律：
 * 1. **默认收起且不预挂技术原文**：收起态 DOM 里没有 code / 原始错误（沿用 D5 已验收的
 *    「页面上 0 段技术原文」口径），只多一行下划线小字。
 * 2. **空态不占位**：没有 code 时整块不渲染（不出现空开关）。
 * 3. **只做展示**：不复制、不上报、不改错误语义；`message` 有值才一起展开。
 * 4. 同一屏可能有多条，调用方传唯一 `testId`。
 */
export interface TechnicalCodeDetailsProps {
  /** 技术码（服务端 `error.code` / 领域错误码）。空值 = 没有可展开的技术细节。 */
  code: string | null | undefined
  /** 原始错误原文（可选）；与 code 一起展开，便于复制给排障。 */
  message?: string | null
  /** `data-testid`；默认 `technical-code`。开关为 `<testId>-toggle`、code 为 `<testId>-code`。 */
  testId?: string
  /** 外层附加类名（布局用，如 `basis-full` / `mx-auto`）。 */
  className?: string
  /** 开关文案；默认「技术细节」。 */
  label?: string
}

const TOGGLE_CLASS = 'w-fit cursor-pointer select-none rounded text-[10px] text-slate-600 underline decoration-dotted underline-offset-2 transition-colors hover:text-slate-900 active:scale-[0.99] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-400 dark:text-slate-300 dark:hover:text-slate-100'

const BODY_CLASS = 'mt-1 flex min-w-0 max-w-full flex-wrap items-baseline gap-x-2 gap-y-0.5 break-all rounded border border-slate-200 bg-white/70 px-1.5 py-1 font-mono text-[10px] leading-relaxed text-slate-600 dark:border-slate-700 dark:bg-slate-950/60 dark:text-slate-300'

export function TechnicalCodeDetails(props: TechnicalCodeDetailsProps) {
  const [open, setOpen] = useState(false)
  const code = (props.code ?? '').trim()
  // 空态：没有技术码就不渲染开关（不占位、不给「点了没东西」的假入口）。
  if (code.length === 0) return null
  const message = (props.message ?? '').trim()
  const testId = props.testId ?? 'technical-code'
  return (
    <div data-testid={testId} data-code={code} data-open={open ? 'true' : 'false'} className={`min-w-0 ${props.className ?? ''}`.trim()}>
      <button
        type="button"
        data-testid={`${testId}-toggle`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        title={open ? '收起技术细节' : '展开技术细节：错误码与原始错误（鼠标、Tab + Enter、触屏点按都可达）'}
        className={TOGGLE_CLASS}
      >
        {props.label ?? '技术细节'}
      </button>
      {open ? (
        <div className={BODY_CLASS}>
          <code data-testid={`${testId}-code`}>{code}</code>
          {message.length === 0 ? null : <span data-testid={`${testId}-message`}>{message}</span>}
        </div>
      ) : null}
    </div>
  )
}
