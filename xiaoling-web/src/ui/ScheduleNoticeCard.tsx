import { formatBeijingDateTime, type DispatchScheduleView as AssistantScheduleView } from '@personal/assistant-schedule/contract'
import { useEffect, useState, type ReactNode } from 'react'
import type { ScheduleNoticeView } from '../store/apply-frame.ts'
import { useAssistantScheduleStore, type ScheduleUiError } from '../store/assistant-schedule-store.ts'

/**
 * 列表可能早于这张卡片拉取（比如先打开过定时任务页）：卡片里的规则不在列表里时先重拉一次，
 * 重拉后仍没有才判定「已撤销」。模块级记录避免同一 id 反复重拉。
 */
const refreshedForIds = new Set<string>()

export function ScheduleNoticeCards(props: { notices: ScheduleNoticeView[]; onOpenSchedules?: (scheduleId?: string) => void }) {
  const loading = useAssistantScheduleStore((state) => state.loading)
  const items = useAssistantScheduleStore((state) => state.items)
  const removedIds = useAssistantScheduleStore((state) => state.removedIds)
  useEffect(() => {
    if (loading) return
    const missing = props.notices
      .map((notice) => notice.schedule.id)
      .filter((id) => !refreshedForIds.has(id) && removedIds[id] !== true && !items.some((item) => item.id === id))
    if (missing.length === 0) return
    for (const id of missing) refreshedForIds.add(id)
    void useAssistantScheduleStore.getState().load()
  }, [props.notices, items, removedIds, loading])
  return (
    <div className="mx-auto flex w-full max-w-[720px] flex-col gap-2 px-4 pb-2">
      {props.notices.map((notice) => (
        <ScheduleNoticeCard key={notice.seq} notice={notice} {...(props.onOpenSchedules === undefined ? {} : { onOpenSchedules: props.onOpenSchedules })} />
      ))}
    </div>
  )
}

function whenText(view: AssistantScheduleView, now: number): string {
  if (view.rule.repeat === 'once' && typeof view.rule.at === 'number') return formatBeijingDateTime(view.rule.at, now)
  return view.ruleText
}

function ErrorLine(props: { error: ScheduleUiError }) {
  return (
    <div data-testid="schedule-card-error" role="alert" className="mt-2 text-xs" style={{ color: 'var(--a-err-text)' }}>
      <p>{props.error.message}</p>
      <details className="mt-0.5">
        <summary className="w-fit cursor-pointer select-none text-[11px] underline decoration-dotted underline-offset-2">技术细节</summary>
        <code className="mt-1 block break-all text-[11px]">{props.error.detail}</code>
      </details>
    </div>
  )
}

function Row(props: { label: string; children: ReactNode; testId?: string }) {
  return (
    <div className="flex min-w-0 gap-3 text-sm">
      <span className="w-[4.5rem] shrink-0 a-text-3">{props.label}</span>
      <span data-testid={props.testId} className="min-w-0 flex-1 [overflow-wrap:anywhere] a-text">{props.children}</span>
    </div>
  )
}

const BUTTON = 'inline-flex min-h-9 items-center rounded-xl px-3 text-xs font-medium transition-colors disabled:opacity-50'

function ScheduleNoticeCard(props: { notice: ScheduleNoticeView; onOpenSchedules?: (scheduleId?: string) => void }) {
  const { notice } = props
  const id = notice.schedule.id
  const live = useAssistantScheduleStore((state) => state.items.find((item) => item.id === id))
  const loading = useAssistantScheduleStore((state) => state.loading)
  const removed = useAssistantScheduleStore((state) => state.removedIds[id] === true)
  const busy = useAssistantScheduleStore((state) => state.busyId === id)
  const now = useAssistantScheduleStore((state) => state.now)
  const [error, setError] = useState<ScheduleUiError | null>(null)
  const view = live ?? notice.schedule
  const gone = removed || (refreshedForIds.has(id) && !loading && live === undefined && notice.kind !== 'cancelled')
  const open = (scheduleId?: string) => props.onOpenSchedules?.(scheduleId)

  if (notice.kind === 'cancelled' || notice.kind === 'updated') {
    return (
      <div data-testid="schedule-card" data-kind={notice.kind} className="a-card rounded-2xl px-4 py-3 text-sm a-text-2">
        {notice.kind === 'cancelled'
          ? <>已取消「<span className="a-text">{notice.schedule.title}</span>」</>
          : <>已更新「<span className="a-text">{notice.schedule.title}</span>」：{notice.schedule.ruleText}</>}
        <button type="button" onClick={() => open()} className="ml-2 text-xs underline decoration-dotted underline-offset-2 a-text-2">查看全部定时任务</button>
      </div>
    )
  }

  const isTask = view.kind === 'ai_task'
  const pending = view.status === 'pending_confirm'
  const header = gone
    ? (isTask && pending ? '已放弃这个定时任务' : '已撤销')
    : isTask
      ? (pending ? '要建这个定时任务吗？' : '已创建定时任务')
      : '已建好提醒'

  const act = async (run: () => Promise<ScheduleUiError | null>) => {
    setError(null)
    const failure = await run()
    if (failure !== null) setError(failure)
  }

  if (gone) {
    return (
      <div data-testid="schedule-card" data-kind={notice.kind} data-state="gone" className="a-card flex flex-wrap items-center gap-x-2 rounded-2xl px-4 py-2.5 text-sm a-text-3">
        <span>{header}「{view.title}」</span>
        {error && <span>{error.message}</span>}
        <button type="button" onClick={() => open()} className="text-xs underline decoration-dotted underline-offset-2 a-text-2">查看全部定时任务</button>
      </div>
    )
  }

  return (
    <div data-testid="schedule-card" data-kind={notice.kind} data-state={view.status} className="a-card rounded-2xl px-4 py-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className={`text-sm font-medium ${gone ? 'a-text-3' : 'a-text'}`}>{header}</p>
        {isTask ? <span className="shrink-0 rounded-full a-surface-2 px-2 py-0.5 text-[11px] a-text-2">AI 任务</span> : null}
      </div>
      {gone ? null : (
        <div className="flex flex-col gap-1.5">
          {isTask ? <Row label="名称">{view.title}</Row> : null}
          <Row label="时间" testId="schedule-card-when">
            {whenText(view, now)}
            {!pending && view.rule.repeat !== 'once' && view.nextAt !== null ? <span className="a-text-3">（下次 {formatBeijingDateTime(view.nextAt, now)}）</span> : null}
          </Row>
          <Row label={isTask ? '要做的事' : '内容'}>{view.body}</Row>
          {isTask ? <Row label="结果">发到主对话</Row> : null}
          <Row label="通知">{view.push ? '网页内提醒，手机推送遵循「通知与推送」设置' : '仅网页内提醒'}</Row>
          {isTask && pending ? <Row label="费用">每次执行都会花模型费用，可在「费用」里的「定时任务」查看</Row> : null}
        </div>
      )}
      {error === null ? null : <ErrorLine error={error} />}
      <div className="mt-3 flex flex-wrap gap-2">
        {gone ? (
          <button type="button" onClick={() => open()} className={`${BUTTON} a-text-2 a-hover`}>查看全部定时任务</button>
        ) : isTask && pending ? (
          <>
            <button
              type="button"
              data-testid="schedule-card-confirm"
              disabled={busy}
              onClick={() => void act(() => useAssistantScheduleStore.getState().confirm(view))}
              className={`${BUTTON} a-primary`}
            >
              {busy ? '正在创建…' : '确认创建'}
            </button>
            <button type="button" data-testid="schedule-card-edit" onClick={() => open(id)} className={`${BUTTON} a-border border a-text-2 a-hover`}>先改一改</button>
            <button
              type="button"
              data-testid="schedule-card-dismiss"
              disabled={busy}
              onClick={() => void act(() => useAssistantScheduleStore.getState().remove(id))}
              className={`${BUTTON} a-text-2 a-hover`}
            >
              不用了
            </button>
          </>
        ) : (
          <>
            <button type="button" data-testid="schedule-card-edit" onClick={() => open(id)} className={`${BUTTON} a-border border a-text-2 a-hover`}>修改</button>
            <button
              type="button"
              data-testid="schedule-card-undo"
              disabled={busy}
              onClick={() => void act(() => useAssistantScheduleStore.getState().remove(id))}
              className={`${BUTTON} a-text-2 a-hover`}
            >
              {isTask ? '删除' : '撤销'}
            </button>
            <button type="button" onClick={() => open()} className={`${BUTTON} a-text-2 a-hover`}>查看全部定时任务</button>
          </>
        )}
      </div>
    </div>
  )
}
