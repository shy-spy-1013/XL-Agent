import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ChatState } from '../store/apply-frame.ts'
import { activeTool, toolState } from './assistant-waiting-mood.ts'
import { mountOrb, type OrbState } from './clay-orb.ts'
import './assistant-orb.css'

const labels: Record<OrbState, string> = {
  idle: '', thinking: '正在梳理思路…', mail: '正在翻邮件…', web: '正在查网页…',
  daily: '正在处理日常事务…', approval: '等你拍板 ›', done: '已完成',
}

function ClayOrb({ state }: { state: OrbState }) {
  const host = useRef<HTMLButtonElement>(null)
  const instance = useRef<ReturnType<typeof mountOrb>>()
  const id = 'xl-orb-' + useId().replace(/[^a-zA-Z0-9_-]/g, '')
  useLayoutEffect(() => {
    const orb = mountOrb(host.current!, id)
    instance.current = orb
    return () => orb.dispose()
  }, [id])
  useLayoutEffect(() => instance.current?.select(state), [state])
  return <button type="button" ref={host} className="xl-clay-orb" data-testid="assistant-orb" data-state={state} aria-label="戳一戳晓灵" />
}

export function AssistantOrb({ chat, running, approval, count, open }: {
  chat: ChatState; running: boolean; approval: boolean; count: number; open: () => void
}) {
  // 仅对当前页面观察到的成功收尾亮星。历史快照、失败和中止不庆祝。
  const last = useRef({ topic: chat.topic, running: false, seq: chat.turnDone?.seq })
  const [done, setDone] = useState(false)
  const seq = chat.turnDone?.seq
  const success = chat.turnDone?.finishReason === 'stop'
  useEffect(() => {
    const settled = last.current.topic === chat.topic && !running && success
      && (last.current.running || (last.current.seq !== undefined && seq !== last.current.seq))
    last.current = { topic: chat.topic, running, seq }
    setDone(settled)
    if (!settled) return
    const timer = window.setTimeout(() => setDone(false), 2200)
    return () => clearTimeout(timer)
  }, [chat.topic, running, success, seq])

  const tool = running ? activeTool(chat) : ''
  const state: OrbState = approval ? 'approval' : running ? toolState(tool) : done ? 'done' : 'idle'
  const activity = state === 'daily' && tool === 'manage_ledger' ? '正在核对账本…' : labels[state]
  const showCount = !approval && count > 0
  const label = showCount ? `${count} 个任务进行中 ›` : activity
  return (
    <section className="xl-orb-group" data-testid="assistant-orb-group" aria-label="晓灵状态">
      <ClayOrb state={state} />
      {state === 'done' && (
        <span className="xl-afterglow" aria-hidden="true">
          {Array.from({ length: 14 }, (_, i) => (
            <span key={i} style={{ transform: `rotate(${i * 360 / 14}deg)` }}><i /></span>
          ))}
        </span>
      )}
      {label && (
        <button type="button" className="xl-status-pill a-text-2"
          data-testid={showCount ? 'assistant-running-tasks-pill' : 'assistant-status-pill'}
          aria-label={approval ? '等你拍板，查看确认卡' : `${label}，查看后台任务与定时进度`} onClick={open}>
          {label}
        </button>
      )}
    </section>
  )
}
