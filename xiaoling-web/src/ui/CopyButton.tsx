import { useCallback, useEffect, useRef, useState } from 'react'
import { copyRichText, copyText } from './clipboard.ts'
import { shellIcon } from './icons.ts'

/**
 * 复制按钮（消息 / 代码块共用）：可访问名称 + 短暂「已复制」反馈。
 *
 * 反馈计时器在卸载时清理；复制失败显示「复制失败」，不假装成功。
 */
export function CopyButton(props: {
  rich?: boolean
  text: string
  testId: string
  label?: string
  copiedLabel?: string
  className?: string
  title?: string
}) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current)
  }, [])

  const onClick = useCallback(async (): Promise<void> => {
    const ok = await (props.rich ? copyRichText : copyText)(props.text)
    setState(ok ? 'copied' : 'failed')
    if (timerRef.current !== null) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      setState('idle')
    }, 1_800)
  }, [props.text, props.rich])

  const idleLabel = props.label ?? '复制'
  const copiedLabel = props.copiedLabel ?? '已复制'
  return (
    <button
      type="button"
      data-testid={props.testId}
      data-copy-state={state}
      onClick={() => void onClick()}
      title={props.title ?? '复制原始文本'}
      className={props.className ?? 'inline-flex items-center gap-1 rounded-md border border-zinc-200/80 bg-zinc-50 px-2 py-0.5 text-[11px] font-medium text-zinc-500 transition-colors hover:border-zinc-300 hover:bg-zinc-100 hover:text-zinc-800'}
    >
      <span aria-hidden="true" className="inline-flex items-center">
        {shellIcon(state === 'copied' ? 'check' : 'copy', 'h-3.5 w-3.5')}
      </span>
      <span>{state === 'copied' ? copiedLabel : state === 'failed' ? '复制失败' : idleLabel}</span>
    </button>
  )
}
