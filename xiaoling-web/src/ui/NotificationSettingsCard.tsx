import { useEffect, useState } from 'react'
import { getDeviceIdentity, isIosSafariBrowser } from '../lib/device-identity.ts'
import {
  isPushSupportedInBrowser,
  useAssistantNotificationsStore,
} from '../store/assistant-notifications-store.ts'
import { shellIcon } from './icons.ts'

const BTN_PRIMARY = 'a-primary inline-flex min-h-10 items-center justify-center rounded-xl px-4 text-xs font-medium transition-opacity hover:opacity-85 disabled:opacity-50'
const BTN_SECONDARY = 'a-surface a-border a-text a-hover inline-flex min-h-10 items-center justify-center rounded-xl border px-3.5 text-xs font-medium transition-colors disabled:opacity-50'

function channelLabel(channel: string): string {
  switch (channel) {
    case 'pwa':
      return '桌面应用'
    case 'feishu':
      return '飞书'
    case 'weixin':
      return '微信'
    case 'wecom':
      return '企微'
    default:
      return '网页'
  }
}

/** 步骤 3：晓灵「设置 → 通知与推送」卡片（完整覆盖未开启/iOS 引导/权限拒绝/加载中/已开启/报错 5 态）。 */
export function NotificationSettingsCard() {
  const {
    available,
    loaded,
    loading,
    busy,
    settings,
    devices,
    error,
    notice,
    load,
    registerCurrentDevice,
    enablePush,
    disablePush,
    removeDevice,
    updateSettings,
    sendTest,
  } = useAssistantNotificationsStore()

  const identity = getDeviceIdentity()
  const [dndEnabled, setDndEnabled] = useState(settings.dndEnabled)
  const [dndStart, setDndStart] = useState(settings.dndStart)
  const [dndEnd, setDndEnd] = useState(settings.dndEnd)
  const [allowReminder, setAllowReminder] = useState(settings.allowReminderDuringDnd)
  const [formDirty, setFormDirty] = useState(false)

  useEffect(() => {
    void (async () => {
      await registerCurrentDevice()
      await load()
    })()
  }, [load, registerCurrentDevice])

  useEffect(() => {
    if (!formDirty) {
      setDndEnabled(settings.dndEnabled)
      setDndStart(settings.dndStart)
      setDndEnd(settings.dndEnd)
      setAllowReminder(settings.allowReminderDuringDnd)
    }
  }, [formDirty, settings])

  const currentDevice = devices.find((item) => item.deviceId === identity.deviceId)
  const pushEnabledHere = currentDevice?.pushEnabled === true
  const pushSupported = isPushSupportedInBrowser()
  const iosSafariGuide = isIosSafariBrowser()
  const permissionDenied = typeof window !== 'undefined'
    && 'Notification' in window
    && window.Notification.permission === 'denied'

  const saveDnd = async () => {
    const err = await updateSettings({
      dndEnabled,
      dndStart,
      dndEnd,
      allowReminderDuringDnd: allowReminder,
    })
    if (err === null) {
      setFormDirty(false)
    }
  }

  return (
    <section
      data-testid="notification-settings-card"
      className="a-card flex flex-col gap-4 rounded-2xl p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold a-text">通知与推送</h2>
            {pushEnabledHere ? (
              <span
                data-testid="notification-push-badge"
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium"
                style={{
                  color: 'var(--a-ok-text)',
                  background: 'color-mix(in srgb, var(--a-ok-text) 12%, transparent)',
                }}
              >
                {shellIcon('check', 'h-3 w-3')}
                <span>已开启</span>
              </span>
            ) : (
              <span
                data-testid="notification-push-badge"
                className="a-surface-2 a-text-3 inline-flex items-center rounded-full px-2 py-0.5 text-[11px]"
              >
                未开启
              </span>
            )}
          </div>
          <p className="mt-1 text-xs leading-relaxed a-text-2">
            后台任务哪台设备问的就在哪台提醒；定时提醒全端送达，一端点已读其余端自动消掉。
          </p>
        </div>
      </div>

      {!loaded && loading ? (
        <p data-testid="notification-settings-loading" className="text-xs a-text-3">正在读取通知设置…</p>
      ) : null}

      {loaded && !available ? (
        <p className="text-xs a-text-3">当前环境暂未启用通知推送服务。</p>
      ) : null}

      {/* iOS Safari 普通网页引导 */}
      {iosSafariGuide ? (
        <div
          data-testid="notification-ios-guide"
          className="a-warn rounded-xl px-3.5 py-3 text-xs leading-relaxed"
        >
          <p className="font-medium">在 iPhone 上接收锁屏推送只需一步：</p>
          <p className="mt-1">
            先点击 Safari 底部的「分享」按钮，选择「添加到主屏幕」，再从桌面打开「晓灵」图标回到这里点开启。
          </p>
        </div>
      ) : null}

      {/* 权限拒绝或浏览器不支持提示 */}
      {!iosSafariGuide && permissionDenied ? (
        <div
          data-testid="notification-permission-denied"
          className="a-warn rounded-xl px-3.5 py-3 text-xs leading-relaxed"
        >
          这台设备已经拒绝了通知权限。请在浏览器地址栏左侧的站点设置里把「通知」改为允许，再回来点击开启。
        </div>
      ) : null}

      {!iosSafariGuide && !permissionDenied && !pushSupported && loaded && available ? (
        <div
          data-testid="notification-unsupported"
          className="a-surface-2 a-text-2 rounded-xl px-3.5 py-3 text-xs leading-relaxed"
        >
          当前浏览器不支持系统推送，网页内弹条仍然正常使用。想收锁屏通知的话，建议改用新版 Chrome、Edge 或将网页添加到手机主屏幕。
        </div>
      ) : null}

      {/* 主操作按钮 */}
      {available ? (
        <div className="flex flex-wrap items-center gap-2">
          {pushEnabledHere ? (
            <>
              <button
                type="button"
                data-testid="notification-test-btn"
                disabled={busy}
                onClick={() => void sendTest()}
                className={BTN_PRIMARY}
              >
                {busy ? '处理中…' : '发一条测试推送'}
              </button>
              <button
                type="button"
                data-testid="notification-disable-btn"
                disabled={busy}
                onClick={() => void disablePush()}
                className={BTN_SECONDARY}
              >
                关闭本机推送
              </button>
            </>
          ) : (
            <button
              type="button"
              data-testid="notification-enable-btn"
              disabled={busy || !pushSupported || iosSafariGuide}
              onClick={() => void enablePush()}
              className={BTN_PRIMARY}
            >
              {busy ? '开启中…' : '开启本机推送'}
            </button>
          )}
        </div>
      ) : null}

      {/* 夜间免打扰设置 */}
      {available ? (
        <div className="a-border flex flex-col gap-3 border-t pt-4">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium a-text">夜间免打扰（北京时间）</p>
              <p className="mt-0.5 text-[11px] a-text-3">免打扰期间，审批、后台任务和定时 AI 结果只在网页内显示。仅纯定时提醒可按下方开关推送到手机。</p>
            </div>
            <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap text-xs a-text-2">
              <input
                type="checkbox"
                data-testid="notification-dnd-toggle"
                checked={dndEnabled}
                disabled={busy}
                onChange={(event) => {
                  setDndEnabled(event.target.checked)
                  setFormDirty(true)
                }}
                className="h-4 w-4 accent-neutral-900 dark:accent-neutral-100"
              />
              <span>{dndEnabled ? '开启' : '关闭'}</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs a-text-2">
            <label className="flex items-center gap-1.5">
              <span>开始</span>
              <input
                type="time"
                data-testid="notification-dnd-start"
                value={dndStart}
                disabled={busy || !dndEnabled}
                onChange={(event) => {
                  setDndStart(event.target.value)
                  setFormDirty(true)
                }}
                className="a-surface a-border a-text rounded-lg border px-2.5 py-1.5 text-xs disabled:opacity-50"
              />
            </label>
            <label className="flex items-center gap-1.5">
              <span>结束</span>
              <input
                type="time"
                data-testid="notification-dnd-end"
                value={dndEnd}
                disabled={busy || !dndEnabled}
                onChange={(event) => {
                  setDndEnd(event.target.value)
                  setFormDirty(true)
                }}
                className="a-surface a-border a-text rounded-lg border px-2.5 py-1.5 text-xs disabled:opacity-50"
              />
            </label>
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-xs a-text-2">
            <input
              type="checkbox"
              data-testid="notification-dnd-allow-reminder"
              checked={allowReminder}
              disabled={busy || !dndEnabled}
              onChange={(event) => {
                setAllowReminder(event.target.checked)
                setFormDirty(true)
              }}
              className="h-4 w-4 accent-neutral-900 dark:accent-neutral-100"
            />
            <span>允许纯定时提醒在免打扰期间推送</span>
          </label>

          <div>
            <button
              type="button"
              data-testid="notification-dnd-save"
              disabled={busy}
              onClick={() => void saveDnd()}
              className={BTN_SECONDARY}
            >
              {busy ? '保存中…' : '保存通知偏好'}
            </button>
          </div>
        </div>
      ) : null}

      {/* 已登记设备列表 */}
      {available && devices.length > 0 ? (
        <div className="a-border flex flex-col gap-2 border-t pt-4">
          <p className="text-xs font-medium a-text">已登记设备</p>
          <ul data-testid="notification-device-list" className="flex flex-col gap-1.5">
            {devices.map((device) => {
              const isCurrent = device.deviceId === identity.deviceId
              const suffix = '#' + device.deviceId.slice(-4)
              const active = new Date(device.lastSeenAt).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })
              return (
                <li
                  key={device.deviceId}
                  data-testid="notification-device-row"
                  data-device-id={device.deviceId}
                  className="a-surface-2 flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <p className="break-all font-medium a-text">
                      {device.label} {suffix}
                      {isCurrent ? <span className="ml-1.5 text-[11px] font-normal a-text-3">（当前设备）</span> : null}
                    </p>
                    <p className="text-[11px] a-text-3">
                      <span className="inline-block">最近活跃 {active}</span>{' '}
                      <span className="inline-block">登记于 {new Date(device.createdAt).toLocaleDateString('zh-CN')}</span>
                    </p>
                    <p className="text-[11px] a-text-3">
                      {channelLabel(device.channel)} · {device.pushEnabled ? '已订阅推送' : '仅网页内弹条'}
                    </p>
                  </div>
                  {!isCurrent ? (
                    <button
                      type="button"
                      data-testid="notification-device-remove"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm('移除设备「' + device.label + ' ' + suffix + '」？最近活跃 ' + active + '。')) {
                          void removeDevice(device.deviceId)
                        }
                      }}
                      className="a-text-2 a-hover min-h-8 shrink-0 rounded-lg px-2.5 text-[11px] transition-colors disabled:opacity-50"
                    >
                      移除
                    </button>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}

      {/* 成功提示 */}
      {notice === null ? null : (
        <p data-testid="notification-settings-notice" role="status" className="text-xs" style={{ color: 'var(--a-ok-text)' }}>
          {notice}
        </p>
      )}

      {/* 报错态：纯中文人话 + 默认折叠技术细节 */}
      {error === null ? null : (
        <div
          data-testid="notification-settings-error"
          role="alert"
          className="a-err-banner rounded-xl px-3.5 py-2.5 text-xs"
        >
          <p>{error.message}</p>
          <details className="mt-1">
            <summary className="w-fit cursor-pointer select-none underline decoration-dotted underline-offset-2 opacity-80">
              技术细节
            </summary>
            <code className="mt-1 block break-all opacity-75">{error.detail}</code>
          </details>
        </div>
      )}
    </section>
  )
}
