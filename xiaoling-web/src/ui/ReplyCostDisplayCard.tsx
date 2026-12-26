import { useCostMeterStore } from '../store/cost-meter-store.ts'

export function ReplyCostDisplayCard(props: { audience: 'assistant' | 'workbench' }) {
  const showReplyCost = useCostMeterStore((state) => state.showReplyCost)
  const setShowReplyCost = useCostMeterStore((state) => state.setShowReplyCost)
  const assistant = props.audience === 'assistant'

  return (
    <section
      data-testid="settings-reply-cost-card"
      className={assistant
        ? 'a-card space-y-2 rounded-2xl p-5'
        : 'min-w-0 rounded-xl border border-zinc-200 bg-zinc-50 p-4'}
    >
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className={assistant ? 'text-sm font-medium a-text' : 'text-[15px] font-semibold tracking-tight text-zinc-900'}>
            对话内显示单条回复金额
          </h2>
          <p className={assistant ? 'mt-0.5 text-xs a-text-2' : 'mt-0.5 text-[11px] leading-relaxed text-zinc-500'}>
            在每条回复的「复制」旁边显示估算金额；关闭后不再显示，不影响上下文圆环里的本对话累计。
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={showReplyCost ? 'true' : 'false'}
          data-testid="settings-show-reply-cost-toggle"
          onClick={() => setShowReplyCost(!showReplyCost)}
          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
            showReplyCost
              ? (assistant ? 'a-primary' : 'bg-[#111113]')
              : (assistant ? 'a-surface-2 a-border border' : 'bg-zinc-300')
          }`}
          title={showReplyCost ? '点击关闭单条回复金额显示' : '点击开启单条回复金额显示'}
        >
          <span
            aria-hidden="true"
            className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${
              showReplyCost ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
      </div>
    </section>
  )
}
