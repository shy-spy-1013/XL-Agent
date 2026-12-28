import { useEffect, useRef, useState } from 'react'
import { probeAuth } from '../protocol/rpc.ts'

const LIMIT = 10 * 1024 * 1024
const stopTracks = (stream?: MediaStream) => stream?.getTracks().forEach(t => t.stop())
type Take = {
  recorder?: MediaRecorder
  stream?: MediaStream
  started?: number
  timer?: number
  deadline?: number
  chunks: Blob[]
  failed?: boolean
  send?: boolean
}

export function useVoiceInput(disabled: boolean, visible: boolean, session: string, send: (text: string) => Promise<boolean | undefined>) {
  const take = useRef<Take>()
  const press = useRef<{ id: number; start: number; y: number }>()
  const request = useRef<AbortController>()
  const [phase, setPhase] = useState<'idle' | 'asking' | 'record' | 'processing' | 'failed'>('idle')
  const [seconds, setSeconds] = useState(0)
  const [problem, setProblem] = useState('')
  const [draft, setDraft] = useState<Blob>()
  const [transcript, setTranscript] = useState('')
  const [slide, setSlide] = useState(false)
  const latest = useRef({ send, session })
  latest.current = { send, session }

  function cancelRequest() {
    const current = request.current
    request.current = undefined
    current?.abort()
  }

  function interrupt() {
    const t = take.current
    if (!t || t.send) return
    t.failed = true
    stop(!!t.recorder)
  }
  useEffect(() => { if (!visible) interrupt() }, [visible])

  function stop(deliver: boolean) {
    const t = take.current
    if (!t) return
    clearInterval(t.timer)
    clearTimeout(t.deadline)
    press.current = undefined
    if (deliver && !t.recorder) {
      take.current = undefined
      setPhase('failed')
      setProblem('麦克风还没有准备好，允许录音后请再试一次。')
      return
    }
    t.send = deliver
    if (!t.send) { take.current = undefined; setPhase('idle') }
    else setPhase('processing')
    if (t.recorder?.state === 'recording') t.recorder.stop()
    stopTracks(t.stream)
  }
  useEffect(() => {
    const cancel = () => { if (document.hidden) interrupt() }
    document.addEventListener('visibilitychange', cancel)
    return () => {
      document.removeEventListener('visibilitychange', cancel)
      stop(false)
      cancelRequest()
    }
  }, [])
  useEffect(() => {
    stop(false)
    cancelRequest()
    setPhase('idle')
    setDraft(undefined)
    setTranscript('')
    setProblem('')
  }, [session])

  async function deliver(blob: Blob, known = '') {
    if (request.current && !request.current.signal.aborted) return
    const ctrl = new AbortController()
    request.current = ctrl
    setDraft(blob)
    setPhase('processing')
    setProblem('')
    let text = known
    // 可能切走后又切回同一会话，回执还要核对请求实例。
    const isCurrent = () => request.current === ctrl && latest.current.session === session
    function failed() {
      setProblem(text ? '未确认送达，请先核对对话再重试。' : '未能识别，录音已保留。请检查「设置 → 语音与分享」，重试或改用打字。')
      setPhase('failed')
    }
    const timer = window.setTimeout(() => {
      if (!isCurrent()) return
      cancelRequest()
      failed()
    }, 65000)
    const clearDeadline = () => clearTimeout(timer)
    ctrl.signal.addEventListener('abort', clearDeadline, { once: true })
    try {
      if (!text) {
        const res = await fetch('/api/assistant/transcribe', {
          method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': blob.type.split(';')[0] },
          body: blob, signal: ctrl.signal,
        })
        if (!res.ok) throw new Error()
        const result = await res.json()
        if (typeof result.text !== 'string' || !result.text.trim()) throw new Error()
        text = result.text.trim()
      }
      clearDeadline()
      if (!isCurrent()) return
      setTranscript(text)
      if (!await latest.current.send(text)) throw new Error()
      if (!isCurrent()) return
      setDraft(undefined)
      setTranscript('')
      setPhase('idle')
    } catch {
      if (isCurrent()) failed()
    } finally {
      clearDeadline()
      ctrl.signal.removeEventListener('abort', clearDeadline)
      if (request.current === ctrl) request.current = undefined
    }
  }

  async function start() {
    if (disabled || take.current || phase !== 'idle') return
    const t: Take = { chunks: [] }
    take.current = t
    setPhase('asking')
    setProblem('')
    setSlide(false)
    setSeconds(0)
    try {
      const mimeType = ['audio/webm;codecs=opus', 'audio/mp4'].find(type => MediaRecorder.isTypeSupported(type))
      if (!mimeType) throw new Error()
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (take.current !== t) { stopTracks(stream); return }
      t.stream = stream
      const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 96000 })
      t.recorder = recorder
      recorder.ondataavailable = e => { if (e.data.size) t.chunks.push(e.data) }
      recorder.onerror = () => { t.failed = true; if (take.current === t) stop(true) }
      recorder.onstop = () => {
        if (take.current !== t) return
        clearInterval(t.timer)
        clearTimeout(t.deadline)
        stopTracks(stream)
        take.current = undefined
        press.current = undefined
        const audio = new Blob(t.chunks, { type: recorder.mimeType || mimeType })
        if (!audio.size || audio.size > LIMIT || !t.send || t.failed) {
          setDraft(audio.size ? audio : undefined)
          setProblem(audio.size > LIMIT ? '录音超过 10 MB，未发送。请下载保留后分段录音。' : audio.size ? '录音已暂停，已保留录到的部分，确认后可识别并发送。' : '录音中断，请重新录音或打字。')
          setPhase('failed')
        } else void deliver(audio)
      }
      recorder.start()
      t.started = performance.now()
      setPhase('record')
      t.timer = window.setInterval(() => setSeconds(Math.floor((performance.now() - t.started!) / 1000)), 250)
      t.deadline = window.setTimeout(() => stop(true), 120000)
    } catch {
      if (take.current !== t) return
      stop(false)
      setProblem('无法录音，请检查麦克风权限或改用打字。')
      setPhase('failed')
    }
  }
  function toggle() {
    if (take.current) stop(true)
    else void start()
  }
  const recording = phase === 'record'
  const button = <button type="button" data-testid="voice-button" aria-label={recording ? '结束录音并发送' : '按住说话'}
    title="按住说话，松手发送。轻点开始或结束，上滑取消" aria-pressed={recording}
    disabled={!recording && phase !== 'asking' && (disabled || phase !== 'idle')}
    className={'inline-flex size-10 shrink-0 touch-none items-center justify-center rounded-full select-none disabled:opacity-50 ' + (recording ? 'a-primary' : 'a-text-2 a-hover')}
    onContextMenu={e => e.preventDefault()}
    onPointerDown={e => {
      if (!e.isPrimary || e.button !== 0) return
      if (take.current) { stop(true); return }
      e.currentTarget.setPointerCapture(e.pointerId)
      press.current = { id: e.pointerId, start: performance.now(), y: e.clientY }
      void start()
    }}
    onPointerMove={e => { if (press.current?.id === e.pointerId) setSlide(press.current.y - e.clientY > 55) }}
    onPointerCancel={() => interrupt()}
    onLostPointerCapture={() => { if (press.current) interrupt() }}
    onPointerUp={e => {
      const p = press.current
      if (p?.id !== e.pointerId) return
      press.current = undefined
      if (p.y - e.clientY > 55) stop(false)
      else if (performance.now() - p.start > 350) stop(true)
    }}
    onClick={e => { if (e.detail === 0) toggle() }}>
    <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.7" strokeLinecap="round">
      <rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4M9 22h6" />
    </svg>
  </button>
  const status = phase === 'idle' ? null : <div data-testid="voice-status" className="a-surface-2 mb-2 flex flex-wrap items-center gap-2 rounded-2xl px-3 py-2 text-xs">
    {phase === 'asking' && <span>请允许使用麦克风…</span>}
    {recording && <>
      <span className="xl-wave" aria-hidden="true">{Array.from({length: 10}, (_,i) => <i key={i} style={{ height: [7,12,19,11,23,16,9,22,13,7][i], animationDelay: -i * .17 + 's' }} />)}</span>
      <span className="mr-auto tabular-nums">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2,'0')} / 2:00</span>
    </>}
    {(recording || phase === 'asking') && <button type="button" className="a-hover min-h-10 rounded-xl px-2" onClick={() => stop(false)}>取消</button>}
    {recording && <button type="button" className="a-primary min-h-10 rounded-xl px-3" onClick={() => stop(!slide)}>{slide ? '松开取消' : '松开发送'}</button>}
    {phase === 'processing' && <span role="status">{transcript ? '正在发送…' : '正在识别语音…'}</span>}
    {phase === 'failed' && <>
      <p role="alert" className="w-full min-w-0 [overflow-wrap:anywhere]">{problem}</p>
      {transcript && <p className="max-h-24 w-full overflow-y-auto break-all">{transcript}</p>}
      {draft && draft.size <= LIMIT && <button type="button" disabled={disabled} className="a-primary min-h-10 rounded-xl px-3"
        onClick={() => void deliver(draft, transcript)}>{transcript ? '重试发送' : '重试识别'}</button>}
      {draft && <button type="button" className="min-h-10" onClick={() => {
        const a = document.createElement('a')
        a.href = URL.createObjectURL(draft)
        a.download = '语音草稿.' + (draft.type.startsWith('audio/mp4') ? 'm4a' : 'webm')
        a.click()
        setTimeout(() => URL.revokeObjectURL(a.href), 10000)
      }}>下载录音</button>}
      <button type="button" className="min-h-10" onClick={() => {
        setDraft(undefined); setTranscript(''); setPhase('idle')
      }}>{draft ? '丢弃录音' : '关闭'}</button>
    </>}
  </div>
  return { button, status }
}

// 只有已登录的页面可以领取。删除成功才解析，两个标签同时领取最多一个成功。
export async function consumeSharedDraft() {
  if (await probeAuth() !== 'authenticated') return
  const cache = await caches.open('xiaoling-share-v1')
  const key = '/share-capture'
  const response = await cache.match(key)
  if (!response) return
  const expires = Number(response.headers.get('x-expires-at'))
  const valid = Number.isFinite(expires) && expires > Date.now()
  if (!await cache.delete(key) || !valid || expires <= Date.now()) return
  const form = await response.formData()
  const text = ['title', 'text', 'url'].map(k => form.get(k)).filter(v => typeof v === 'string' && !!v).join('\n')
  const image = form.get('image')
  if (expires <= Date.now() || (!text && !(image instanceof File))) return
  return { text, image: image instanceof File ? image : undefined }
}
