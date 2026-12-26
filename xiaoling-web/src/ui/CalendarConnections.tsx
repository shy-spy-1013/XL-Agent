import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { ExternalExtensionView, ExtensionInput, RemoteTool } from '@personal/assistant-connectors/contract'
import { useAssistantConnectorsStore } from '../store/assistant-connectors-store.ts'
import { ErrorBox, Switch } from './AssistantScheduleView.tsx'
import { connectionCall, field, primary, safeLabel, secondary, wrap, type CalendarData, type CalendarSource, type SourceInput } from './calendar-api.ts'

type Entry = CalendarSource | ExternalExtensionView
type Draft = SourceInput | ExtensionInput
type Feedback = { message: string; detail?: string }
const actions = 'flex flex-wrap items-center gap-2'

function Tools({ tools }: { tools: readonly RemoteTool[] }) {
  return <ul className="a-border mt-2 space-y-2 border-t pt-3">
    {tools.length === 0 && <li>尚未发现可用工具</li>}
    {tools.map(tool => <li key={tool.name} className={actions}>
      <span className={'a-text flex-1 ' + wrap}>{safeLabel(tool.name)}</span>
      <span className={'rounded-full px-2 py-1 text-[11px] ' + (tool.readOnly ? 'a-ok-banner' : 'a-warn')}>
        {tool.readOnly ? '只读直通' : '写删需确认'}
      </span>
    </li>)}
  </ul>
}

function message(state?: Feedback) {
  if (!state) return null
  return state.detail ? <ErrorBox error={{ message: state.message, detail: state.detail }} />
    : <p role="status" className="a-ok-banner rounded-xl px-3 py-2">{state.message}</p>
}

function ConnectionEditor({ entry, presets, save, close }: {
  entry?: Entry; presets?: CalendarData['presets']; save: (draft: Draft) => Promise<void>; close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [presetId, setPresetId] = useState(entry?.presetId ?? 'icloud')
  const preset = presets?.find(p => p.id === presetId)
  const ics = preset?.id === 'ics'
  const [working, setWorking] = useState('')
  const [response, setResponse] = useState<Feedback>()
  const [tools, setTools] = useState<RemoteTool[]>()
  useEffect(() => {
    const root = dialog.current!
    root.showModal()
    return () => root.close()
  }, [])

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (working) return
    const testing = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'test'
    const data = new FormData(e.currentTarget)
    const read = (key: string) => String(data.get(key) ?? '').trim()
    const url = read('url')
    const secret = read('secret')
    const name = read('name')
    setTools(undefined)
    if (url) {
      const address = URL.parse(url)
      if (!address || address.protocol !== 'https:' || address.username || address.password || address.hash || (!ics && address.search)) {
        setResponse({ message: '请填写 HTTPS 网址，账号和授权请单独填写。', detail: '地址格式无效' })
        return
      }
    }
    if (!name || secret && [name, url, read('username')].some(v => v.includes(secret))) {
      setResponse({ message: '请填写名称，勿将凭证填在公开字段。', detail: '请核对名称和地址' })
      return
    }
    const base = { id: entry?.id, name, enabled: entry?.enabled ?? true, ...(secret ? { secret } : {}) }
    const draft: Draft = preset ? {
      ...base, presetId: preset.id, writable: !ics && data.has('writable'),
      ...(!entry ? { url, username: read('username'), calendarPath: read('path') } : {}),
    } : { ...base, transport: 'streamable-http', url }
    setResponse(undefined)
    setWorking(testing ? '正在测试连接…' : '正在保存并连接…')
    try {
      if (!testing) await save(draft)
      else if (preset) {
        const result = await connectionCall<{ok: boolean; count: number}>('CalendarTestSource', { input: draft })
        if (!result.ok) throw new Error()
        setResponse({ message: '连接成功，发现 ' + result.count + ' 条日程。' })
      } else {
        const result = await connectionCall<{tools: RemoteTool[]}>('ConnectorsTestExtension', { input: { draft } })
        setTools(result.tools)
        setResponse({ message: '连接成功，保存后即可使用。' })
      }
    } catch (error) {
      setResponse({ message: testing ? '连接失败，请检查网址和授权后重试。' : '未确认保存结果，请刷新后核对。',
        detail: error instanceof Error && / · HTTP [0-9]+$/u.test(error.message) ? error.message : (preset ? '日历' : '远程服务') + (testing ? '连接测试失败' : '配置写入未确认') })
    } finally { setWorking('') }
  }

  return <dialog aria-label={preset ? '日历连接' : '服务连接'} ref={dialog} onCancel={e => working ? e.preventDefault() : close()}
    className="a-card a-text m-auto max-h-[90dvh] w-[min(92vw,460px)] rounded-3xl p-5 text-xs backdrop:bg-black/40">
    <form onSubmit={submit} onChange={() => { setResponse(undefined); setTools(undefined) }}>
      <fieldset disabled={!!working} className="flex min-w-0 flex-col gap-3">
        <h2 className="text-base font-semibold">{entry ? '编辑' : '添加'}{preset ? '外部日历' : '外部 MCP 服务'}</h2>
        {preset && <label>日历类型<select className={field} disabled={!!entry} value={preset.id} onChange={e => setPresetId(e.target.value)}>
          {presets?.map(p => <option key={p.id} value={p.id}>{p.id === 'ics' ? '.ics 只读订阅' : p.name}</option>)}
        </select></label>}
        <p className="a-text-2 leading-relaxed">{preset ? entry ? '更换账号或地址请新建日历。' : preset.hint :
          '仅支持 HTTPS 远程服务。更换网址时请重新填写授权。'}</p>
        <div key={presetId} className="flex min-w-0 flex-col gap-3">
          <label>{preset ? '日历名称' : '服务名称'}<input className={field} required name="name" defaultValue={entry?.name ?? preset?.name} /></label>
          {(!entry || !preset) && <label>{ics ? '订阅链接' : 'HTTPS 网址'}
            <input type={ics ? 'password' : 'url'} autoComplete="off" required className={field} name="url" placeholder="https://"
              defaultValue={ics ? undefined : entry?.url ?? preset?.url} /></label>}
          {preset && !ics && !entry && <>
            <label>用户名<input required className={field} name="username" /></label>
            <label>日历路径（可选）<input className={field} name="path" /></label>
          </>}
          {!ics && <label>{preset ? '授权码或专用密码' : 'Bearer Token（可选）'}
            <input className={field} name="secret" required={!!preset && !entry} autoComplete="new-password" type="password"
              placeholder={entry && ('kind' in entry || entry.hasSecret) ? '已设置，留空保留原授权' : '仅用于连接，保存后不可见'} /></label>}
          {preset && !ics && <label className={actions}><input type="checkbox" name="writable" defaultChecked={!entry || 'kind' in entry && entry.writable} />允许写入，每次都需确认</label>}
        </div>
        {working && <p role="status">{working}</p>}
        {message(response)}
        {tools && <Tools tools={tools} />}
        <div className={actions + ' mt-1'}>
          <button type="button" className={secondary + ' mr-auto'} onClick={close}>取消</button>
          {entry?.enabled !== false && <button className={secondary} value="test">测试连接</button>}
          <button className={primary} value="save">保存</button>
        </div>
      </fieldset>
    </form>
  </dialog>
}

export function ConnectionCard({ calendar = false }: { calendar?: boolean }) {
  const extensions = useAssistantConnectorsStore(s => s.extensions)
  const loading = useAssistantConnectorsStore(s => s.loading || !s.loaded)
  const error = useAssistantConnectorsStore(s => s.error)
  const [data, setData] = useState<CalendarData>()
  const [busy, setBusy] = useState(calendar ? '正在读取日历…' : '')
  const [feedback, setFeedback] = useState<Feedback>()
  const [editing, setEditing] = useState<Entry | 'new'>()
  const [removing, setRemoving] = useState<string>()
  async function refresh() {
    if (!calendar) return useAssistantConnectorsStore.getState().load()
    setData(await connectionCall<CalendarData>('CalendarBootstrap'))
  }
  async function run(label: string, task: () => Promise<string>) {
    setBusy(label)
    setFeedback(undefined)
    try {
      const result = await task()
      await refresh()
      if (result) setFeedback({ message: result })
    } catch {
      setFeedback({ message: '连接状态暂时无法确认，请刷新核对。', detail: label + '未收到有效回复' })
    } finally { setBusy('') }
  }
  useEffect(() => {
    if (calendar) void run('正在读取日历…', async () => '')
  }, [calendar])
  async function save(input: Draft) {
    const row = await connectionCall<Entry>(calendar ? 'CalendarUpsertSource' : 'ConnectorsUpsertExtension', { input })
    setEditing(undefined)
    await run('正在刷新…', async () => row.status === 'error' ? '' : row.enabled ? '已保存并连接。' : '已停用。')
  }
  const rows = calendar ? data?.sources.filter(row => row.kind !== 'local') : extensions
  const pending = busy || (!calendar && loading ? '正在读取服务…' : '')
  return <section data-testid={calendar ? 'calendar-settings' : 'mcp-settings'}
    className={'a-card a-text-2 flex flex-col gap-3 rounded-2xl p-5 text-xs leading-relaxed ' + wrap}>
    <header className="flex items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <h2 className="a-text text-sm font-semibold">{calendar ? '我的日历' : '外部 MCP 服务'}</h2>
        <p className="mt-1">{calendar ? '本地日程（已默认启用）' : '仅主人可用。只读工具可直接查询，写入或删除前会请你确认。'}</p>
      </div>
      <button className={primary} disabled={!!pending || !rows} onClick={() => { setFeedback(undefined); setEditing('new') }}>
        {calendar ? '添加日历' : '添加服务'}
      </button>
    </header>
    {pending ? <p role="status">{pending}</p> : ((!calendar && error) || feedback?.detail) ?
      <ErrorBox error={{ message: '未能确认连接状态，请刷新核对。', detail: feedback?.detail ?? '读取服务失败' }}
        onRetry={() => void run('正在刷新…', async () => '')} /> : message(feedback)}
    {!pending && rows?.length === 0 && <p>{calendar ? '尚未连接外部日历，本地日程和提醒可正常使用。' : '还没有添加服务。'}</p>}
    {rows?.map(row => {
      const cal = 'kind' in row
      const failed = row.status === 'error'
      return <article key={row.id} className={'a-surface-2 space-y-2 rounded-xl p-3 ' + wrap}>
        <div className={actions}>
          <strong className={'a-text flex-1 text-sm ' + wrap}>{safeLabel(row.name)}</strong>
          <span>{!row.enabled ? '已停用' : failed ? '待重连' : '已连接'}</span>
          <Switch on={row.enabled} label={(row.enabled ? '停用' : '启用') + safeLabel(row.name)} disabled={!!pending}
            onChange={enabled => void run('正在更新…', async () => {
              const input = cal && row.presetId !== 'local' ? { id: row.id, presetId: row.presetId, enabled } :
                { id: row.id, name: row.name, transport: 'streamable-http', url: row.url, enabled }
              const result = await connectionCall<Entry>(cal ? 'CalendarUpsertSource' : 'ConnectorsUpsertExtension', { input })
              return result.status === 'error' ? '' : enabled ? '已启用。' : '已停用。'
            })} />
        </div>
        {cal ? <p>{row.kind === 'ics' ? '.ics 只读订阅' : row.writable ? '写入需确认' : '只读'}
          {row.lastSyncAt && ' · 上次同步 ' + new Date(row.lastSyncAt).toLocaleString('zh-CN')}</p> :
          <><p>{row.hasSecret ? '已设置授权' : '未设置授权'}</p>{row.enabled && !failed && <Tools tools={row.tools ?? []} />}</>}
        {failed && <p role="alert" className="a-warn rounded-lg px-3 py-2">连接未成功，请编辑并核对地址和授权。</p>}
        <details><summary className="w-fit cursor-pointer">技术细节</summary>
          <p>{URL.parse(row.url)?.origin}</p>
        </details>
        {removing === row.id ? <div className={actions}>
          <p className="w-full">{cal ? '将清除本地副本和关联提醒，外部日历不受影响。' : '删除后将移除授权和全部工具。'}</p>
          <button className={secondary} onClick={() => setRemoving(undefined)}>返回</button>
          <button className={primary} disabled={!!pending} onClick={() => void run('正在删除…', async () => {
            await connectionCall(cal ? 'CalendarRemoveSource' : 'ConnectorsRemoveExtension', { id: row.id })
            setRemoving(undefined)
            return '已删除。'
          })}>确认删除</button>
        </div> : <div className={actions}>
          <button className={secondary} disabled={!!pending} onClick={() => setEditing(row)}>编辑</button>
          {row.enabled && <button className={secondary} disabled={!!pending} onClick={() => void run(cal ? '正在同步…' : '正在测试连接…', async () => {
            if (!cal) {
              const result = await connectionCall<{tools: RemoteTool[]}>('ConnectorsTestExtension', { input: { id: row.id } })
              return '连接成功，发现 ' + result.tools.length + ' 个工具。'
            }
            const result = await connectionCall<CalendarSource>('CalendarSync', { id: row.id })
            return result.status === 'connected' ? '同步完成。' : ''
          })}>{cal ? '立即同步' : '测试连接'}</button>}
          <button className={secondary + ' ml-auto'} disabled={!!pending} onClick={() => setRemoving(row.id)}>删除</button>
        </div>}
      </article>
    })}
    {editing && <ConnectionEditor entry={editing === 'new' ? undefined : editing} presets={data?.presets}
      save={save} close={() => setEditing(undefined)} />}
  </section>
}
