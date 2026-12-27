import { useEffect, useState } from 'react'
import {
  JIANGUOYUN_WEBDAV_PRESET, type CloudDriveTestResult,
  EMAIL_PROVIDER_PRESETS,
  detectEmailPresetByAddress,
  findEmailPreset,
  resolveEmailAuthPortal,
  type EmailAccountView,
  type EmailProviderPresetId,
  type EmailTestResult,
} from '@personal/assistant-connectors/contract'
import { useAssistantConnectorsStore } from '../store/assistant-connectors-store.ts'

const BTN_PRIMARY = 'a-primary inline-flex min-h-9 items-center justify-center rounded-[10px] px-3.5 text-xs font-medium whitespace-nowrap transition-opacity hover:opacity-85 disabled:opacity-50'
const BTN_SECONDARY = 'a-surface a-border-strong a-text a-hover inline-flex min-h-9 items-center justify-center rounded-[10px] border px-3 text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-50'
const BTN_GHOST = 'a-text-2 a-hover inline-flex min-h-9 items-center justify-center rounded-[10px] px-2.5 text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-50'

function serverFields(account: Pick<EmailAccountView, 'imapHost' | 'imapPort' | 'imapSecure' | 'smtpHost' | 'smtpPort' | 'smtpSecure'>) {
  const { imapHost, imapPort, imapSecure, smtpHost, smtpPort, smtpSecure } = account
  return { imapHost, imapPort, imapSecure, smtpHost, smtpPort, smtpSecure }
}

/**
 * 外部账户连接器第 1 拍：「设置 → 我的邮箱 & 更多外部服务与扩展」（主人独占，零黑话，不加左栏 Tab）。
 */
export function ConnectorsSettingsCard() {
  const {
    available,
    vaultMode,
    loaded,
    loading,
    busy,
    emailAccounts,
    habits,
    error,
    notice,
    load,
    upsertEmail,
    setNewMail,
    testEmail,
    removeEmail,
    saveHabit,
  } = useAssistantConnectorsStore()

  const [modalOpen, setModalOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | undefined>(undefined)
  const [provider, setProvider] = useState<EmailProviderPresetId>('qq')
  const [email, setEmail] = useState('')
  const [authCode, setAuthCode] = useState('')
  const [servers, setServers] = useState(() => serverFields(findEmailPreset('qq')))
  const [testingId, setTestingId] = useState<string | null>(null)
  const [inlineToast, setInlineToast] = useState<{ ok: boolean; message: string; tech?: string } | null>(null)
  const [habitOpen, setHabitOpen] = useState(false)
  const [habitDraft, setHabitDraft] = useState('')
  const [modalTestResult, setModalTestResult] = useState<EmailTestResult | null>(null)
  const [modalTesting, setModalTesting] = useState(false)

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    setHabitDraft(habits['mail-steward'] ?? '')
  }, [habits])

  if (loaded && !available && error === null) return null

  const selectPreset = (presetId: EmailProviderPresetId) => {
    setProvider(presetId)
    setServers(serverFields(findEmailPreset(presetId)))
    setAuthCode('')
    setModalTestResult(null)
  }

  const openAddModal = (presetId: EmailProviderPresetId = 'qq') => {
    setEditingId(undefined)
    selectPreset(presetId)
    setEmail('')
    setModalOpen(true)
  }

  const openReconnectModal = (account: EmailAccountView) => {
    setEditingId(account.id)
    setProvider(account.provider)
    setServers(serverFields(account))
    setEmail(account.email)
    setAuthCode('')
    setModalTestResult(null)
    setModalOpen(true)
  }

  const preset = findEmailPreset(provider)
  const portal = resolveEmailAuthPortal(preset, servers.imapHost)

  const changeEmail = (nextEmail: string) => {
    if (editingId !== undefined) return
    setEmail(nextEmail)
    const detected = detectEmailPresetByAddress(nextEmail)
    if (detected && detected !== provider) selectPreset(detected)
    else setModalTestResult(null)
  }

  const closeModal = () => {
    setModalOpen(false)
    setAuthCode('')
    setModalTestResult(null)
  }
  const formError = !servers.imapHost.trim() || !servers.smtpHost.trim() ? '请填写收信和发信服务器地址。'
    : [servers.imapPort, servers.smtpPort].some(port => !Number.isInteger(port) || port < 1 || port > 65535)
      ? '端口须为 1 到 65535 的整数。' : null
  const draft = { id: editingId, provider, email: email.trim(), authCode: authCode.trim(), ...servers }

  const runModalTest = async () => {
    setModalTesting(true)
    setModalTestResult(null)
    try {
      const result = await testEmail({ draft })
      setModalTestResult(result)
    } finally {
      setModalTesting(false)
    }
  }

  const handleSaveEmail = async () => {
    const res = await upsertEmail(draft)
    if (res.ok) {
      closeModal()
      setInlineToast({ ok: true, message: `${res.account.displayName} 已保存，可以随时查信和起草邮件了。` })
    } else {
      setModalTestResult({ ok: false, message: res.error.message, tech: res.error.detail })
    }
  }

  const handleRowTest = async (account: EmailAccountView) => {
    setTestingId(account.id)
    setInlineToast(null)
    try {
      const res = await testEmail({ id: account.id })
      setInlineToast({ ok: res.ok, message: `${account.displayName}：${res.message}`, tech: res.tech })
    } finally {
      setTestingId(null)
    }
  }

  return (
    <div className="flex flex-col gap-4" data-testid="connectors-settings-section">
      {/* 我的邮箱卡片 */}
      <section className="a-card flex flex-col gap-4 rounded-2xl p-5" data-testid="connectors-email-card">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold a-text">我的邮箱</h2>
            <p className="mt-1 text-xs leading-relaxed a-text-2">
              只用邮箱官方「授权码」，不保存你的登录密码。查信和看附件自动完成，发信和批量清理前会先问你。
            </p>
          </div>
          {available ? (
            <button
              type="button"
              data-testid="connectors-add-email-btn"
              onClick={() => openAddModal('qq')}
              className={BTN_PRIMARY}
            >
              + 添加邮箱
            </button>
          ) : null}
        </div>

        {!loaded ? (
          <p className="text-xs a-text-3">正在读取邮箱连接…</p>
        ) : !available ? null : emailAccounts.length === 0 ? (
          <div className="a-surface-2 a-border rounded-xl border px-4 py-4 text-xs a-text-2">
            <p className="m-0">还没有连接邮箱。添加时输入邮箱地址，晓灵会自动识别常见邮箱，也可以手动选择。</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" onClick={() => openAddModal('qq')} className={BTN_SECONDARY}>连接 QQ 邮箱</button>
              <button type="button" onClick={() => openAddModal('126')} className={BTN_SECONDARY}>连接网易 126</button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            {emailAccounts.map((account) => (
              <div
                key={account.id}
                data-testid="connector-email-row"
                data-provider={account.provider}
                className="a-surface-2 a-border flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-[13px] border px-3.5 py-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13.5px] font-semibold a-text">{account.displayName}</span>
                    {account.status === 'connected' ? (
                      <span
                        className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium"
                        style={{ backgroundColor: 'var(--a-ok-bg)', borderColor: 'var(--a-ok-border)', color: 'var(--a-ok-text)' }}
                      >
                        ● 已连接
                      </span>
                    ) : account.status === 'auth_expired' ? (
                      <span
                        data-testid="connector-auth-expired-badge"
                        className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium"
                        style={{ backgroundColor: 'var(--a-err-bg)', borderColor: 'var(--a-err-border)', color: 'var(--a-err-text)' }}
                      >
                        授权码已失效，需重连
                      </span>
                    ) : (
                      <span
                        className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium"
                        style={{ backgroundColor: 'var(--a-warn-bg)', borderColor: 'var(--a-warn-border)', color: 'var(--a-warn-text)' }}
                      >
                        连接待检查
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 truncate text-xs a-text-2">
                    {account.email}
                    {account.status === 'auth_expired' ? ' · 查信与清理已暂停' : account.status === 'connected' && account.lastSyncAt !== null ? ' · 收发就绪' : ''}
                  </p>
                  {account.status === 'connected' ? (
                    <button type="button" role="switch" aria-checked={account.newMailEnabled !== false}
                      aria-label={`${account.email} 新邮件提醒`} disabled={busy}
                      className="a-text-2 mt-1 inline-flex min-h-8 items-center gap-2 whitespace-nowrap text-xs disabled:opacity-50"
                      onClick={() => { setInlineToast(null); void setNewMail(account.id, account.newMailEnabled === false) }}>
                      <span aria-hidden="true" className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 ${account.newMailEnabled === false ? 'bg-slate-400' : 'bg-emerald-600'}`}>
                        <span className={`h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${account.newMailEnabled === false ? '' : 'translate-x-4'}`} />
                      </span>
                      新邮件提醒
                    </button>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {account.status === 'auth_expired' ? (
                    <button
                      type="button"
                      data-testid="connector-reconnect-btn"
                      onClick={() => openReconnectModal(account)}
                      className={BTN_PRIMARY}
                    >
                      重新填写授权码
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={testingId === account.id}
                        onClick={() => { void handleRowTest(account) }}
                        className={BTN_SECONDARY}
                      >
                        {testingId === account.id ? '检测中…' : '测试连接'}
                      </button>
                      <button
                        type="button"
                        onClick={() => openReconnectModal(account)}
                        className={BTN_GHOST}
                      >
                        改授权码
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => { void removeEmail(account.id) }}
                    className={BTN_GHOST}
                  >
                    断开
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {inlineToast !== null ? (
          <div
            role="status"
            data-testid="connector-inline-status"
            className="rounded-xl border px-3 py-2 text-xs leading-relaxed"
            style={inlineToast.ok
              ? { backgroundColor: 'var(--a-ok-bg)', borderColor: 'var(--a-ok-border)', color: 'var(--a-ok-text)' }
              : { backgroundColor: 'var(--a-err-bg)', borderColor: 'var(--a-err-border)', color: 'var(--a-err-text)' }}
          >
            {inlineToast.message}
            {inlineToast.tech !== undefined ? (
              <details className="mt-1.5 text-[11px] opacity-80">
                <summary className="cursor-pointer">技术细节</summary>
                <p className="mt-1 break-all font-mono">{inlineToast.tech}</p>
              </details>
            ) : null}
          </div>
        ) : null}

        {notice !== null && inlineToast === null ? (
          <p className="text-xs" style={{ color: 'var(--a-ok-text)' }}>{notice}</p>
        ) : null}
        {error !== null ? (
          <div
            role="alert"
            className="rounded-xl border px-3 py-2 text-xs"
            style={{ backgroundColor: 'var(--a-err-bg)', borderColor: 'var(--a-err-border)', color: 'var(--a-err-text)' }}
          >
            {error.message}
            {error.detail !== undefined ? (
              <details className="mt-1 text-[11px] opacity-80">
                <summary className="cursor-pointer">技术细节</summary>
                <p className="mt-1 break-all font-mono">{error.detail}</p>
              </details>
            ) : null}
          </div>
        ) : null}
        {!available && error !== null ? (
          <button
            type="button"
            data-testid="connectors-reload-btn"
            className={`${BTN_SECONDARY} self-start`}
            disabled={loading}
            onClick={() => { void load() }}
          >
            {loading ? '加载中…' : '重新加载'}
          </button>
        ) : null}

        {/* 邮件管家个人习惯 */}
        {available ? (
          <div className="a-border border-t pt-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold a-text">邮件管家个人习惯</span>
              <button type="button" onClick={() => setHabitOpen((v) => !v)} className={BTN_GHOST}>
                {habitOpen ? '收起' : '编辑规矩'}
              </button>
            </div>
            {habitOpen ? (
              <div className="mt-2 flex flex-col gap-2">
                <p className="text-[11px] a-text-2">用大白话写下希望晓灵遵守的小规矩（比如哪些邮件绝不能动）：</p>
                <textarea
                  data-testid="connector-habit-input"
                  value={habitDraft}
                  onChange={(e) => setHabitDraft(e.target.value)}
                  rows={3}
                  placeholder="例如：来自家人、银行、快递和发票通知的邮件绝不清理；清理广告时一律只移入回收站。"
                  className="a-bg a-border-strong a-text w-full resize-y rounded-[11px] border px-3 py-2 text-xs leading-relaxed"
                />
                <div>
                  <button
                    type="button"
                    data-testid="connector-habit-save"
                    disabled={busy}
                    onClick={() => { void saveHabit('mail-steward', habitDraft) }}
                    className={BTN_SECONDARY}
                  >
                    保存习惯
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      <DriveSettingsCard />
      {/* 添加 / 重连邮箱引导弹窗 */}
      {modalOpen ? (
        <div
          data-testid="connector-email-modal"
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--xl-modal-backdrop)', backdropFilter: 'blur(4px)', WebkitBackdropFilter: 'blur(4px)' }}
          onClick={(e) => { if (e.target === e.currentTarget && !modalTesting && !busy) closeModal() }}
        >
          <section
            className="a-surface a-border-strong flex max-h-[calc(100vh-32px)] w-full max-w-[472px] flex-col gap-3.5 overflow-y-auto rounded-[20px] border p-5"
            style={{ boxShadow: 'var(--xl-modal-shadow)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="m-0 text-[17px] font-semibold a-text">
                {editingId !== undefined ? `重新连接${preset.label}` : `连接${preset.label}`}
              </h3>
              <button type="button" disabled={busy || modalTesting} onClick={closeModal} className={BTN_GHOST}>关闭</button>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {EMAIL_PROVIDER_PRESETS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={editingId !== undefined || modalTesting || busy}
                  data-testid={`connector-preset-${item.id}`}
                  aria-pressed={provider === item.id}
                  onClick={() => selectPreset(item.id)}
                  className={`min-h-11 rounded-full px-1 text-xs font-medium whitespace-nowrap ${provider === item.id
                    ? 'a-primary'
                    : 'a-surface-2 a-border-strong a-text-2 border'}`}
                >
                  {item.shortLabel}
                </button>
              ))}
            </div>

            <div
              className="rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed"
              style={{ backgroundColor: 'var(--a-warn-bg)', borderColor: 'var(--a-warn-border)', color: 'var(--a-warn-text)' }}
            >
              <strong>{preset.guideTitle}</strong>
              <ol className="mt-1 mb-0 list-decimal pl-4">
                {preset.guideSteps.map((step) => <li key={step}>{step}</li>)}
              </ol>
              {portal && (
                <div className="mt-2 flex flex-col items-start gap-1">
                  <a
                    href={portal.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="connector-auth-portal-link"
                    className="inline-flex min-h-8 max-w-full items-center gap-1 rounded-lg border border-current/40 px-2.5 font-medium hover:underline"
                  >
                    {portal.label} <span aria-hidden="true">↗</span>
                  </a>
                  <p className="m-0 text-[length:11px] leading-relaxed">{portal.hint}。当前已填内容会保留。</p>
                </div>
              )}
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium a-text-2" htmlFor="xl-mail-addr">邮箱地址</label>
              <input
                id="xl-mail-addr"
                data-testid="connector-email-input"
                type="email"
                disabled={editingId !== undefined || modalTesting || busy}
                value={email}
                onChange={(e) => changeEmail(e.target.value)}
                placeholder={preset.domains?.[0] ? `例如 ${provider === 'qq' ? '123456' : 'name'}@${preset.domains[0]}` : '例如 name@company.com'}
                className="a-bg a-border-strong a-text min-h-10 rounded-[10px] border px-3 text-[13px]"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium a-text-2" htmlFor="xl-mail-auth">{preset.authLabel}</label>
              <input
                id="xl-mail-auth"
                data-testid="connector-auth-input"
                type="password"
                disabled={modalTesting || busy}
                autoComplete="off"
                value={authCode}
                onChange={(e) => { setAuthCode(e.target.value); setModalTestResult(null) }}
                placeholder={preset.authPlaceholder}
                className="a-bg a-border-strong a-text min-h-10 rounded-[10px] border px-3 text-[13px]"
              />
            </div>

            <p className="-mt-2 text-[11px] a-text-3" data-testid="connector-vault-mode">
              {vaultMode === 'encrypted' ? '授权码已启用加密保存，不进备份。' : '授权码在本机 0600 受保护存放，不进备份。'}
            </p>
            <details className="text-xs a-text-3">
              <summary className="cursor-pointer select-none">服务器参数{provider === 'corp' ? '（可修改）' : '（已自动配好）'}</summary>
              {provider === 'corp' ? (
                <fieldset disabled={modalTesting || busy} className="a-surface-2 mt-2 min-w-0 space-y-3 rounded-xl p-3">
                  <p className="a-text-2 leading-relaxed">默认腾讯企业邮。阿里邮请按管理员提供的地址和端口填写。取消直连后将使用 STARTTLS 加密。</p>
                  {(['imap', 'smtp'] as const).map(protocol => {
                    const label = protocol === 'imap' ? '收信' : '发信'
                    const host = `${protocol}Host` as const
                    const port = `${protocol}Port` as const
                    const secure = `${protocol}Secure` as const
                    return (
                      <div key={protocol} className="grid min-w-0 grid-cols-[minmax(0,1fr)_72px] gap-2 a-text-2">
                        <label>{label}服务器
                          <input data-testid={`connector-${host}`} value={servers[host]} autoComplete="off"
                            onChange={e => { setServers({ ...servers, [host]: e.target.value }); setModalTestResult(null) }}
                            className="a-bg a-border-strong a-text mt-1 h-9 w-full rounded-lg border px-2" />
                        </label>
                        <label>{label}端口
                          <input type="number" min={1} max={65535} data-testid={`connector-${port}`} value={servers[port] || ''}
                            onChange={e => { setServers({ ...servers, [port]: Number(e.target.value) }); setModalTestResult(null) }}
                            className="a-bg a-border-strong a-text mt-1 h-9 w-full rounded-lg border px-2" />
                        </label>
                        <label className="col-span-2 flex items-center gap-2">
                          <input type="checkbox" data-testid={`connector-${secure}`} checked={servers[secure]}
                            onChange={e => { setServers({ ...servers, [secure]: e.target.checked }); setModalTestResult(null) }} />
                          {label}使用加密直连（SSL/TLS）
                        </label>
                      </div>
                    )
                  })}
                </fieldset>
              ) : <p className="a-surface-2 mt-2 rounded-[10px] px-3 py-2 font-mono text-[11px] a-text-2">{preset.serverSummary}</p>}
            </details>
            {formError && <p role="alert" className="text-xs" style={{ color: 'var(--a-err-text)' }}>{formError}</p>}

            {modalTestResult !== null ? (
              <div
                data-testid="connector-modal-test-result"
                className="rounded-xl border px-3 py-2 text-xs leading-relaxed"
                style={modalTestResult.ok
                  ? { backgroundColor: 'var(--a-ok-bg)', borderColor: 'var(--a-ok-border)', color: 'var(--a-ok-text)' }
                  : { backgroundColor: 'var(--a-err-bg)', borderColor: 'var(--a-err-border)', color: 'var(--a-err-text)' }}
              >
                {modalTestResult.message}
                {modalTestResult.tech !== undefined ? (
                  <details className="mt-1 text-[11px] opacity-80">
                    <summary className="cursor-pointer">技术细节</summary>
                    <p className="mt-1 break-all font-mono">{modalTestResult.tech}</p>
                  </details>
                ) : null}
              </div>
            ) : null}

            <div className="a-border flex items-center justify-between gap-2 border-t pt-3">
              <button
                type="button"
                data-testid="connector-modal-test-btn"
                disabled={busy || modalTesting || !!formError || email.trim().length === 0}
                onClick={() => { void runModalTest() }}
                className={BTN_SECONDARY}
              >
                {modalTesting ? '测试中…' : '测试连接'}
              </button>
              <button
                type="button"
                data-testid="connector-modal-save-btn"
                disabled={busy || modalTesting || !!formError || email.trim().length === 0}
                onClick={() => { void handleSaveEmail() }}
                className={BTN_PRIMARY}
              >
                保存并启用
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  )
}

function DriveSettingsCard() {
  const { driveAccounts, available, loading, error, habits, load, testDrive, upsertDrive, removeDrive, saveHabit } = useAssistantConnectorsStore()
  const account = driveAccounts[0]
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<CloudDriveTestResult | null>(null)
  const [rules, setRules] = useState('')
  const [disconnect, setDisconnect] = useState(false)
  useEffect(() => { setRules(habits['cloud-drive'] ?? '') }, [habits['cloud-drive']])
  const run = async (work: () => Promise<CloudDriveTestResult>) => {
    setBusy(true)
    setResult(null)
    try { setResult(await work()) } finally { setBusy(false) }
  }
  const feedback = result && <p role={result.ok ? 'status' : 'alert'} className="text-xs"
    style={{ color: result.ok ? 'var(--a-ok-text)' : 'var(--a-err-text)' }}>{result.message}</p>
  const inputStyle = 'a-bg a-border-strong a-text mt-1.5 block w-full min-h-10 rounded-[10px] border px-3 text-sm'
  return (
    <section className="a-card flex min-w-0 flex-col gap-4 rounded-2xl p-5 text-xs a-text-2" data-testid="connectors-drive-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold a-text">我的网盘（坚果云）</h2>
        {available && <button className={account ? BTN_SECONDARY : BTN_PRIMARY} disabled={busy || loading}
          onClick={() => { setOpen(true); setResult(null); setDisconnect(false) }}>{account ? '重新连接' : '+ 添加网盘'}</button>}
      </div>
      <p className="leading-relaxed">按需查阅全盘文件。你明确要求时，可在默认目录新建单个文件。覆盖、移动和放入回收站都要先确认。</p>
      {loading ? <p role="status">正在读取网盘连接…</p> : !available && error ?
        <div role="alert">网盘设置加载失败。<button className={BTN_SECONDARY} onClick={() => void load()}>重试</button></div> :
        !account ? <div className="a-surface-2 a-border rounded-xl border p-4">还没有连接坚果云。请准备登录邮箱和应用密码。</div> :
        <div className="a-surface-2 a-border flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5">
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <strong className="a-text">{account.email}</strong>
            <span className="ml-2" style={{ color: account.status === 'connected' ? 'var(--a-ok-text)' : 'var(--a-err-text)' }}>
              {account.status === 'connected' ? '● 已连接' : account.status === 'auth_expired' ? '应用密码已失效' : '连接异常'}
            </span>
            <p className="mt-1.5">默认目录　{account.defaultFolder}</p>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {disconnect ? <>
              <span>将清除应用密码并作废待确认操作。</span>
              <button className={BTN_SECONDARY} disabled={busy} onClick={() => void run(async () => {
                const res = await removeDrive(account.id)
                setDisconnect(false)
                return res
              })}>确认断开</button>
              <button className={BTN_GHOST} disabled={busy} onClick={() => setDisconnect(false)}>取消</button>
            </> : <>
              <button className={BTN_SECONDARY} disabled={busy} onClick={() => void run(() => testDrive({ id: account.id }))}>测试连接</button>
              <button className={BTN_GHOST} disabled={busy} onClick={() => setDisconnect(true)}>断开</button>
            </>}
          </div>
        </div>}
      {!open && (busy ? <p role="status">正在处理…</p> : feedback)}
      {available && <details className="a-border border-t pt-3.5">
        <summary className="cursor-pointer font-semibold a-text">网盘管家个人习惯</summary>
        <textarea className={inputStyle + ' py-2'} rows={3} maxLength={1200} aria-label="网盘习惯" value={rules}
          placeholder="例如，每周的会议纪要按月份归档。" onChange={e => setRules(e.target.value)} />
        <button className={BTN_SECONDARY + ' mt-2'} disabled={busy} onClick={() => void run(async () => {
          const ok = await saveHabit('cloud-drive', rules)
          return { ok, message: ok ? '已保存网盘习惯。' : '保存失败，请重试。' }
        })}>保存网盘习惯</button>
      </details>}
      {open && <div role="dialog" aria-modal="true" aria-label="连接坚果云" data-testid="connector-drive-modal"
        className="fixed inset-0 z-50 flex items-center justify-center p-4"
        style={{ backgroundColor: 'var(--xl-modal-backdrop)', backdropFilter: 'blur(4px)' }}>
        <form className="a-surface a-border-strong flex max-h-[calc(100dvh-32px)] w-full max-w-[472px] flex-col gap-4 overflow-y-auto rounded-[20px] border p-5"
          style={{ boxShadow: 'var(--xl-modal-shadow)' }} onChange={() => setResult(null)}
          onSubmit={e => {
            e.preventDefault()
            const fields = new FormData(e.currentTarget)
            const save = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'save'
            const draft = { id: account?.id, email: String(fields.get('email')), appPassword: String(fields.get('password')), defaultFolder: String(fields.get('folder')) }
            void run(async () => {
              const check = await testDrive({ draft })
              if (!save || !check.ok) return check
              const res = await upsertDrive(draft)
              if (res.ok) setOpen(false)
              return res
            })
          }}>
          <div className="flex items-center justify-between">
            <h3 className="text-[17px] font-semibold a-text">{account ? '重新连接坚果云' : '连接坚果云'}</h3>
            <button type="button" className={BTN_GHOST} disabled={busy} onClick={() => { setOpen(false); setResult(null) }}>关闭</button>
          </div>
          <div className="a-surface-2 rounded-xl p-3 leading-6">
            <ol className="list-decimal pl-5">
              <li>登录坚果云，打开「安全选项」。</li>
              <li>在「第三方应用管理」添加应用，命名为「晓灵」。</li>
              <li>生成应用密码，复制后回到这里粘贴。</li>
            </ol>
            <a className={BTN_SECONDARY + ' mt-2'} target="_blank" rel="noopener noreferrer" href={JIANGUOYUN_WEBDAV_PRESET.authPortalUrl}>去坚果云获取应用密码 ↗</a>
          </div>
          <label>坚果云邮箱<input className={inputStyle} disabled={busy} name="email" required type="email" defaultValue={account?.email} placeholder="name@example.com" /></label>
          <label>应用密码<input className={inputStyle} disabled={busy} name="password" required type="password" autoComplete="off" placeholder="请勿填写登录密码" /></label>
          <label>默认目录<input className={inputStyle} disabled={busy} name="folder" required defaultValue={account?.defaultFolder ?? JIANGUOYUN_WEBDAV_PRESET.defaultFolder} /></label>
          <p className="text-xs leading-relaxed">顶层须是已有的同步文件夹。建议用 /我的坚果云/晓灵，或先在坚果云网页端新建 /晓灵。</p>
          {busy ? <p role="status">正在连接坚果云…</p> : feedback}
          <div className="flex justify-end gap-2">
            <button className={BTN_SECONDARY} disabled={busy} value="test">测试连接</button>
            <button className={BTN_PRIMARY} disabled={busy} value="save">保存连接</button>
          </div>
        </form>
      </div>}
    </section>
  )
}
