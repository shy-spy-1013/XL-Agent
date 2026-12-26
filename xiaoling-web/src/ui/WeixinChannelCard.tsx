import { useEffect, useRef, useState } from 'react'
import {
  computeActiveWindowRemainingMs, type WeixinChannelAccountView, type WeixinChannelBootstrapResponse,
  type WeixinQrSessionView,
} from '@personal/assistant-channels/contract'
import * as api from '../protocol/client.ts'

const primary = 'a-primary min-h-11 rounded-xl px-4 text-xs font-medium disabled:opacity-50'
const secondary = 'a-surface a-border a-text a-hover min-h-11 rounded-xl border px-3.5 text-xs font-medium disabled:opacity-50'

export function WeixinChannelCard({ isFriendMode = false }: { isFriendMode?: boolean }) {
  const [account, setAccount] = useState<WeixinChannelAccountView>()
  const [qr, setQr] = useState<WeixinQrSessionView | null>(null)
  const [code, setCode] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [now, setNow] = useState(Date.now)
  const dialog = useRef<HTMLDialogElement>(null)
  const generation = useRef(0)
  const modal = !!qr || confirm
  const connected = account?.status === 'connected'
  const remaining = computeActiveWindowRemainingMs(account?.lastInboundAt ?? null, now)

  function apply(data: WeixinChannelBootstrapResponse) {
    setAccount(data.account)
    setQr(data.qr)
    setNow(Date.now())
  }
  async function act(run: () => Promise<void>) {
    if (busy) return
    generation.current++
    setBusy(true)
    setError('')
    setNotice('')
    try { await run() }
    catch { setError('操作未完成，请检查网络后重试。') }
    finally { setBusy(false) }
  }
  const reload = async () => apply(await api.assistantChannelsBootstrap())
  const start = () => act(async () => {
    setCode('')
    setQr(await api.assistantChannelsStartWeixinQr())
  })
  const cancel = () => act(async () => {
    setConfirm(false)
    setCode('')
    if (qr) {
      setQr(null)
      apply(await api.assistantChannelsCancelWeixinQr(qr.qrSessionId))
    }
  })

  useEffect(() => {
    if (modal) dialog.current?.showModal()
    else dialog.current?.close()
  }, [modal])

  useEffect(() => {
    if (busy || modal) return
    const id = ++generation.current
    const refresh = () => {
      void api.assistantChannelsBootstrap().then(data => {
        if (generation.current === id) apply(data)
      }).catch(() => {
        if (generation.current === id) setError('暂时无法读取微信连接状态，请稍后重试。')
      })
    }
    refresh()
    const timer = setInterval(refresh, 30000)
    return () => { generation.current++; clearInterval(timer) }
  }, [busy, modal])

  useEffect(() => {
    if (busy || !qr || (qr.phase !== 'wait' && qr.phase !== 'scaned')) return
    const id = ++generation.current
    const timer = setTimeout(async () => {
      try {
        const next = await api.assistantChannelsPollWeixinQr(qr.qrSessionId)
        if (id !== generation.current) return
        if (next.phase === 'confirmed') {
          setCode('')
          setQr(null)
          setNotice('微信已连接。')
        } else setQr(next)
      } catch {
        if (id === generation.current) setQr({ ...qr, phase: 'failed', message: '查询中断，请刷新二维码重试。' })
      }
    }, 850)
    return () => { generation.current++; clearTimeout(timer) }
  }, [qr, busy])

  const warning = account?.status === 'expired' || account?.status === 'error'
  const showImage = qr && ['wait', 'scaned', 'need_verifycode'].includes(qr.phase)
  return (
    <section data-testid="weixin-channel-card" className="a-card flex min-w-0 flex-col gap-4 rounded-2xl p-5 text-xs leading-relaxed [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="a-text text-sm font-semibold">微信助手</h2>
        {connected ? (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2 py-0.5 text-emerald-700 dark:text-emerald-400">
            <span className="size-1.5 rounded-full bg-emerald-500" />已连接
          </span>
        ) : !warning && account ? <span className="a-surface-2 a-text-3 rounded-full px-2 py-0.5">未连接</span> : null}
      </div>
      {isFriendMode && <p className="a-text-2">微信和网页共用对话额度。</p>}
      {!account && !error && <p className="a-text-3">正在读取连接状态…</p>}
      {account && !connected && !warning && <p className="a-text-2">用自己的微信扫码，在微信里接着聊主对话、收文件、确认操作。请勿把二维码转发给他人。</p>}
      {warning && <div className="a-warn rounded-xl p-3">
        <p>{account.lastErrorFriendly || '微信登录已过期，请重新扫码连接'}</p>
        {account.lastErrorDetail && <details className="mt-1"><summary className="cursor-pointer">技术细节</summary><p data-testid="weixin-error-detail">{account.lastErrorDetail}</p></details>}
      </div>}
      {connected && <>
        <p className={remaining ? 'a-text-2' : 'a-warn rounded-xl p-3'}>
          {remaining ? '微信直推活跃中 · 剩余 ' + Math.ceil(remaining / 3600000) + ' 小时'
            : account?.lastInboundAt ? '已超 24 小时，在微信给助手发句消息即可恢复直推' : '在微信给助手发句消息，即可开启 24 小时直推。'}
        </p>
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="a-text font-medium">微信主动推送</p>
            <p className="a-text-3 mt-1">关闭或超时后，提醒将转到已开启通知的设备。</p>
          </div>
          <button type="button" aria-label="微信主动推送" role="switch" aria-checked={account?.pushEnabled} disabled={busy}
            className="flex min-h-11 shrink-0 items-center disabled:opacity-50"
            onClick={() => act(async () => apply(await api.assistantChannelsSetWeixinPush(!account?.pushEnabled)))}>
            <span className={'flex h-6 w-11 items-center rounded-full p-1 ' + (account?.pushEnabled ? 'justify-end bg-emerald-600' : 'bg-zinc-400')}>
              <span className="size-4 rounded-full bg-white shadow-sm" />
            </span>
          </button>
        </div>
      </>}
      <div className="flex flex-wrap gap-2">
        {connected && <button type="button" disabled={busy} className={primary} onClick={() => act(async () => {
          await api.assistantChannelsSendWeixinTest()
          setNotice('测试消息已发送，请查看微信。')
        })}>发一条测试消息</button>}
        {account && <button type="button" disabled={busy} className={connected ? secondary : primary} onClick={start}>
          {busy && !connected ? '请稍候…' : connected || warning ? '重新扫码' : '扫码连接微信'}
        </button>}
        {(connected || warning) && <button type="button" disabled={busy} className="min-h-11 px-2 text-rose-600" onClick={() => { setError(''); setConfirm(true) }}>断开连接</button>}
        {error && !modal && <button type="button" disabled={busy} className={secondary} onClick={() => act(reload)}>重新读取</button>}
      </div>
      {!modal && <p role="status" className={(error ? 'a-warn' : 'a-text-2') + ' empty:hidden'}>{error || notice}</p>}
      <dialog ref={dialog} aria-labelledby="weixin-dialog-title" onCancel={event => { event.preventDefault(); void cancel() }}
        className="a-surface a-text m-auto max-h-[calc(100dvh-32px)] w-[calc(100%-32px)] max-w-[368px] overflow-y-auto rounded-2xl p-5 shadow-xl backdrop:bg-black/40 backdrop:backdrop-blur-sm">
        <div className="flex flex-col gap-4">
          <h3 id="weixin-dialog-title" className="text-base font-semibold">{confirm ? '断开微信连接？' : '连接微信助手'}</h3>
          {confirm && <>
            <p>断开后，微信将无法收发晓灵消息。主对话记录会保留。</p>
            <button type="button" disabled={busy} className={primary} onClick={() => act(async () => {
              apply(await api.assistantChannelsDisconnectWeixin())
              setConfirm(false)
            })}>确认断开</button>
          </>}
          {qr && <>
            {showImage && qr.qrDataUrl && <img className="mx-auto aspect-square w-full max-w-[280px] rounded-xl" alt="微信登录二维码" src={qr.qrDataUrl} />}
            <p role="status" className="a-text-2 text-center text-sm">{qr.message}</p>
            {qr.phase === 'need_verifycode' && <form className="flex flex-col gap-2" onSubmit={event => {
              event.preventDefault()
              void act(async () => {
                setQr(await api.assistantChannelsSubmitWeixinVerifyCode(qr.qrSessionId, code))
                setCode('')
              })
            }}>
              <input className="a-border a-surface min-h-11 min-w-0 rounded-xl border px-3 text-base" aria-label="微信验证码" inputMode="numeric" maxLength={12}
                autoComplete="one-time-code" value={code} onChange={event => setCode(event.target.value.replace(/\D/g, ''))} />
              <button disabled={busy || !code} className={primary}>提交验证码</button>
            </form>}
            <button type="button" disabled={busy} className={secondary} onClick={start}>刷新二维码</button>
          </>}
          {error && <p className="a-warn" role="alert">{error}</p>}
          <button type="button" disabled={busy} className={secondary} onClick={cancel}>取消</button>
        </div>
      </dialog>
    </section>
  )
}
