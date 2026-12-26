import { useEffect, useRef, useState } from 'react'
import { request } from './DockSearch.tsx'
import { BTN, ErrorBox } from './AssistantScheduleView.tsx'
import { copyText } from './clipboard.ts'

const providers = { siliconflow: '硅基流动 · 推荐 · 免费预设', openai: 'OpenAI', custom: '自定义兼容服务' }
type Provider = keyof typeof providers
type Config = { configured: boolean; enabled: boolean; provider: Provider; shared?: boolean }
type Share = { configured: boolean; endpoint: string }
const field = 'a-border a-surface mt-1 block w-full min-w-0 rounded-xl border px-3 py-2.5 text-sm'
const card = 'a-card space-y-3 rounded-2xl p-5 text-sm leading-relaxed'
const action = BTN + ' a-surface-2 a-hover'
const primary = BTN + ' a-primary'

export function VoiceSettings() {
  const [config, setConfig] = useState<Config>()
  const [provider, setProvider] = useState<Provider>('siliconflow')
  const [enabled, setEnabled] = useState(false)
  const [share, setShare] = useState<Share>()
  const [token, setToken] = useState('')
  const [message, setMessage] = useState('')
  const [hint, setHint] = useState('')
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState('')
  const key = useRef<HTMLInputElement>(null)
  const base = useRef<HTMLInputElement>(null)
  const model = useRef<HTMLInputElement>(null)
  const configured = config?.configured && config.provider === provider
  const shared = config?.shared && config.provider === provider
  useEffect(() => {
    const ctl = new AbortController()
    setError('')
    const failed = (e: unknown) => { if (!ctl.signal.aborted) setError(String(e)) }
    void request<Config>('SttGetConfig', undefined, ctl.signal).then(c => {
      if (ctl.signal.aborted) return
      setProvider(c.provider)
      setEnabled(c.enabled)
      setConfig(c)
    }).catch(failed)
    void request<Share>('ShareTokenGet', undefined, ctl.signal).then(s => {
      if (!ctl.signal.aborted) setShare(s)
    }).catch(failed)
    return () => ctl.abort()
  }, [retry])
  useEffect(() => {
    if (!token) return
    const timer = window.setTimeout(() => setToken(''), 60000)
    const hide = () => { if (document.hidden) setToken('') }
    document.addEventListener('visibilitychange', hide)
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', hide) }
  }, [token])

  async function speech(test: boolean) {
    setBusy(test ? 'test' : 'save')
    setMessage('')
    try {
      if (test) {
        const result = await request<{ok: boolean}>('SttTest')
        setMessage(result.ok ? '连接成功' : '连接失败，请检查已保存的密钥、模型和地址。')
      } else {
        const apiKey = key.current!.value.trim()
        key.current!.value = ''
        const custom = provider === 'custom' ? { baseUrl: base.current?.value.trim(), model: model.current?.value.trim() } : {}
        const saved = await request<Config>('SttSaveConfig', { provider, enabled, apiKey: apiKey || undefined, ...custom })
        setConfig(saved)
        setMessage(saved.enabled ? '已保存，语音识别已开启。' : '已保存，语音识别已关闭。')
      }
    } catch {
      setMessage(test ? '暂时无法连接，请确认已保存配置。' : '未能保存，请核对服务信息并重新输入密钥。')
    } finally { setBusy('') }
  }
  async function update(revoke: boolean) {
    if (share?.configured && !confirm(revoke ? '吊销后，旧快捷指令将无法再写入剪藏。继续吗？' : '轮换会立即停用旧令牌，需更新快捷指令。继续吗？')) return
    setBusy('share')
    setToken('')
    setHint('')
    try {
      if (revoke) {
        setShare(await request<Share>('ShareTokenRevoke'))
        setHint('令牌已吊销。')
      } else {
        const next = await request<{ token: string; endpoint: string }>('ShareTokenRotate')
        setShare({ configured: true, endpoint: next.endpoint })
        setToken(next.token)
      }
    } catch { setHint('未能确认操作结果，请重新进入本页核对。') }
    finally { setBusy('') }
  }

  return <>
    {error && <ErrorBox error={{message:'部分设置读取失败，请重试。',detail:error}} onRetry={() => setRetry(i => i + 1)} />}
    <section className={card} data-testid="stt-settings">
      <h2 className="text-base font-semibold">语音识别</h2>
      <p className="a-text-2">按住说话，松手后识别并直接发送。微信未转成文字的语音也会交给同一服务。</p>
      {!config ? !error && <p>正在读取…</p> :
        <form onSubmit={e => { e.preventDefault(); void speech(false) }}>
          <fieldset className="min-w-0 space-y-3" disabled={!!busy}>
            <label className="block">识别服务<select className={field} value={provider} onChange={e => {
              setProvider(e.target.value as Provider)
              key.current!.value = ''
              setMessage('')
            }}>{Object.entries(providers).map(([k,v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            {provider === 'custom' ? <div className="grid gap-3 sm:grid-cols-2">
              <label>服务地址<input ref={base} type="url" required={!configured} placeholder={configured ? '留空沿用已存地址' : 'https://…/v1'} className={field} /></label>
              <label>模型名称<input ref={model} required={!configured} placeholder={configured ? '留空沿用已存模型' : '填写模型名称'} className={field} /></label>
            </div> : <p className="a-text-2 break-all text-xs">{provider === 'siliconflow' ? 'FunAudioLLM/SenseVoiceSmall' : 'gpt-4o-mini-transcribe'}</p>}
            {shared && <p className="a-text-2 text-xs">当前使用管理员共享语音服务，可直接使用，也可填入自己的密钥覆盖。</p>}
            <label className="block">服务密钥<input ref={key} type="password" autoComplete="new-password" required={!configured}
              className={field} placeholder={shared ? '已使用共享密钥，留空沿用，或填自己的密钥覆盖' :
                configured ? '已保存，留空不变，换地址需重填' : '仅写入，不回显'} /></label>
            <div className="flex flex-wrap items-center gap-2">
              <label className="mr-auto flex items-center gap-2"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />启用语音识别</label>
              <button className={primary}>{busy === 'save' ? '保存中…' : '保存'}</button>
              <button type="button" disabled={!configured} className={action} onClick={() => void speech(true)}>{busy === 'test' ? '测试中…' : '测试连接'}</button>
            </div>
            <p className="a-text-2 text-xs">测试使用已保存的设置，发送一秒静音，服务商可能计费。</p>
          </fieldset>
        </form>}
      {message && <p role="status">{message}</p>}
    </section>
    <section className={card} data-testid="share-settings">
      <h2 className="text-base font-semibold">手机分享直入</h2>
      <h3 className="font-medium">Android · 分享到晓灵</h3>
      <p className="a-text-2">用 Chrome 打开晓灵，菜单中选择「添加到主屏幕」并安装。在其他应用分享网页、文字或图片时选择晓灵，登录后确认草稿。草稿 5 分钟内有效。</p>
      <h3 className="font-medium">iOS · 快捷指令</h3>
      <p className="a-text-2">专用令牌仅可写入剪藏，没有读取权限。请妥善保管，勿分享带有令牌的快捷指令。</p>
      {!share ? !error && <p>正在读取…</p> : <>
        <ol className="a-text-2 list-decimal space-y-1 pl-5">
          <li>在快捷指令中新建操作，打开「在共享表单中显示」。</li>
          <li>添加「获取 URL 内容」，选择 POST，地址填入 <code className="break-all text-xs">{new URL(share.endpoint, location.origin).href}</code>。</li>
          <li>请求头 Authorization 填写 Bearer、一个空格和令牌。请求体选择表单，将共享输入放入 text、url 或 image 字段。</li>
        </ol>
        <div className="flex flex-wrap gap-2">
          <button disabled={!!busy} className={primary} onClick={() => void update(false)}>{share.configured ? '轮换令牌' : '生成令牌'}</button>
          {share.configured && <button disabled={!!busy} className={action} onClick={() => void update(true)}>吊销令牌</button>}
        </div>
      </>}
      {token && <div className="a-warn space-y-2 rounded-xl p-3">
        <p>仅本次可见，60 秒后或离开本页即隐藏。</p>
        <code className="block break-all text-xs">{token}</code>
        <button className={action} onClick={async () => setHint(await copyText(token) ? '已复制令牌' : '复制失败，请手动复制。')}>复制令牌</button>
        <button className={action} onClick={() => setToken('')}>隐藏</button>
      </div>}
      {hint && <p role="status">{hint}</p>}
    </section>
  </>
}
