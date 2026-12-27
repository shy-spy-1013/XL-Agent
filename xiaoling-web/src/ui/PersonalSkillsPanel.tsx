import { useEffect, useRef, useState } from 'react'
import { formatBeijingDateTime, nextAssistantOccurrence, type AssistantScheduleRule } from '@personal/assistant-schedule/contract'
import {
  inspectMarkdown, slugOf, SKILL_BASE_CAPABILITIES,
  type PersonalSkillInput, type PersonalSkillView, type PersonalSkillRunView,
} from '../protocol/skill-contract.ts'
import { capabilityNames, displayText, SkillFailure, skillError, skillsApi, triggerNames, useSkills } from '../store/personal-skills-store.ts'
import { useAssistantConnectorsStore } from '../store/assistant-connectors-store.ts'
import { useAssistantScheduleStore } from '../store/assistant-schedule-store.ts'
import { selectMainAssistantSession, useSessionStore } from '../store/session-store.ts'
import { useFriendStore } from '../store/friend-store.ts'
import { ErrorBox } from './AssistantScheduleView.tsx'
import { badge, RunContent, smallButton } from './SkillNoticeCard.tsx'
import { shellIcon } from './icons.ts'

const primary = 'a-primary min-h-10 rounded-xl px-4 text-sm font-medium disabled:opacity-50'
const field = 'a-border-strong a-surface a-text mt-1 block min-h-10 w-full min-w-0 max-w-full rounded-xl border px-3 py-2 text-sm'
const statuses = { notified: '已通知', silent: '静默', skipped: '已跳过', failed: '失败' }
const blank: PersonalSkillInput = { name: '', summary: '', instructions: '', triggerMode: 'manual' }
const keywords = (text: string) => text.split(/[,，、\n]/u).map(s => s.trim()).filter(Boolean)
const toggle = (items: string[], id: string) => items.includes(id) ? items.filter(i => i !== id) : [...items,id]

function History({ runs }: { runs: PersonalSkillRunView[] }) {
  return <details className="a-border border-t pt-3" onToggle={e => { if (e.currentTarget.open) void useSkills.getState().refresh() }}>
    <summary className="a-text-2 w-fit cursor-pointer text-xs">近期运行与筛查记录</summary>
    {!runs.length && <p className="a-text-3 mt-3 text-sm">还没有运行记录。</p>}
    {runs.map(run => <div key={run.id} className="a-surface-2 mt-3 space-y-2 rounded-xl p-3 text-sm leading-relaxed">
      <div className="a-text-2 flex flex-wrap items-center gap-2 text-xs">
        <span className={'rounded-full px-2 py-1 ' + (run.status === 'failed' ? 'a-err-banner' : run.status === 'notified' ? 'a-ok-banner' : 'a-surface')}>{statuses[run.status]}</span>
        {run.triggerSource === 'manual' ? '手动运行' : triggerNames[run.triggerSource]} · {formatBeijingDateTime(run.createdAt, Date.now())}
      </div>
      <p>{displayText(run.summary)}</p>
      <RunContent {...run} runId={run.id} />
    </div>)}
  </details>
}

async function download(id: string) {
  const url = URL.createObjectURL(new Blob([await skillsApi.export(id)],{ type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'SKILL.md'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  return '已导出 SKILL.md'
}

export function PersonalSkillsPanel({ locateSkillId, location }: { locateSkillId?: string; location?: object | null }) {
  const { data, error, refresh, loading, runs } = useSkills()
  const schedules = useAssistantScheduleStore(s => s.items)
  const [editor,setEditor] = useState<PersonalSkillInput | 'import'>()
  const [removing,setRemoving] = useState('')
  const [busy,setBusy] = useState(false)
  const [failure,setFailure] = useState<SkillFailure>()
  const [toast,setToast] = useState('')
  const [highlight,setHighlight] = useState('')
  const root = useRef<HTMLElement>(null)
  useEffect(() => { void refresh(); void useAssistantScheduleStore.getState().load() },[refresh,location])
  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''),3000)
    return () => window.clearTimeout(timer)
  },[toast])
  const found = data?.skills.some(s => s.id === locateSkillId)
  useEffect(() => {
    if (!locateSkillId || !found) { setHighlight(''); return }
    setHighlight(locateSkillId)
    root.current?.querySelector('[data-locate-id="' + CSS.escape(locateSkillId) + '"]')?.scrollIntoView({ block: 'center' })
    const timer = window.setTimeout(() => setHighlight(''),5000)
    return () => window.clearTimeout(timer)
  },[found,locateSkillId,location])

  function done(message: string) {
    setToast(message)
    setEditor(undefined)
    setRemoving('')
    setFailure(undefined)
    void useAssistantScheduleStore.getState().load()
  }
  async function act(work: () => Promise<string>) {
    setBusy(true)
    setFailure(undefined)
    setToast('')
    try { done(await work()) }
    catch (e) { setFailure(skillError(e)) }
    finally { setBusy(false) }
  }
  return <section ref={root} data-testid="personal-skills" className="a-text min-w-0 space-y-5 pb-8 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold tracking-tight">流程卡</h1>
      <div className="flex flex-wrap gap-2">
        <button disabled={!data || busy || loading} className={smallButton} onClick={() => setEditor('import')}>导入 SKILL.md</button>
        <button disabled={!data || busy || loading} className={primary} onClick={() => setEditor(blank)}>＋ 新建流程卡</button>
      </div>
    </div>
    <p className="a-text-2 text-sm leading-relaxed">把常做的事写成步骤。对话里叫出卡片名称，或让晓灵按时间、新邮件自动处理。</p>
    {toast && <div className="a-ok-banner sticky top-1 z-10 rounded-xl px-4 py-2 text-sm shadow-sm" role="status">{toast}</div>}
    {(loading || busy) && <p role="status" className="a-text-2 text-sm">{busy ? '正在处理…' : '正在读取流程卡…'}</p>}
    {(error || failure) && <ErrorBox error={(failure ?? error)!} onRetry={() => { setFailure(undefined); void refresh() }} />}
    {locateSkillId && data && !found && !loading && <p className="a-text-2 text-sm">这张流程卡已不在列表中。</p>}
    {data && !data.skills.length && <div className="space-y-3 pt-4">
      <h2 className="font-medium">从一张模板开始</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        {data.templates.map(t => <button key={t.slug} disabled={busy || loading} data-testid="skill-template"
          className="a-card a-hover flex min-w-0 flex-col items-start gap-3 rounded-2xl p-4 text-left" onClick={() => setEditor(t)}>
          <span className="a-surface-2 flex size-10 items-center justify-center rounded-xl">
            {shellIcon(t.triggerMode === 'schedule' ? 'daily' : t.triggerMode === 'mail' ? 'automation' : 'check','size-5')}</span>
          <strong className="font-semibold">{t.name}</strong>
          <span className="a-text-2 flex-1 text-sm leading-relaxed">{t.summary}</span>
          <span className="flex items-center gap-1 text-xs font-medium">使用模板 {shellIcon('chevron-right','size-4')}</span>
        </button>)}
      </div>
    </div>}
    {data?.skills.map(s => {
      const schedule = schedules.find(item => item.id === s.linkedScheduleId)
      return <article key={s.id} data-testid="skill-item" data-locate-id={s.id} data-located={highlight === s.id || undefined}
        className="a-card min-w-0 space-y-3 rounded-2xl p-4 sm:p-5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold">{displayText(s.name)}</h2>
            <span className={badge}>{s.triggerMode === 'schedule' ? schedule?.ruleText ?? (s.linkedScheduleId ? '定时自动跑' : '尚未绑定时间') : triggerNames[s.triggerMode]}</span>
          </div>
          <button role="switch" aria-checked={s.enabled} disabled={busy} className="a-text-2 flex shrink-0 items-center gap-2 text-xs"
            onClick={() => void act(async () => { await skillsApi.toggle(s.id,!s.enabled); return s.enabled ? '已停用' : '已启用' })}>
            {s.enabled ? '已启用' : '已停用'}
            <span className={'flex h-5 w-9 rounded-full p-0.5 ' + (s.enabled ? 'justify-end bg-[var(--a-ok)]' : 'a-surface-2')}>
              <span className="size-4 rounded-full bg-white shadow-sm" />
            </span>
          </button>
        </div>
        <p className="a-text-2 text-sm leading-relaxed">{displayText(s.summary)}</p>
        {s.triggerMode === 'mail' && !data.mailAvailable && <p className="a-warn rounded-lg p-2 text-xs">请先到设置连接邮箱，连接后才会筛查新邮件。</p>}
        <div className="flex flex-wrap items-center gap-2">
          <button disabled={busy || !s.enabled} className={primary} onClick={() => void act(async () => {
            const run = await skillsApi.run(s.id)
            const sessions = useSessionStore.getState()
            if (run.status === 'notified' && !selectMainAssistantSession(sessions.sessions)) await sessions.refresh()
            if (run.status === 'failed') throw new SkillFailure('运行失败，请稍后重试。','可在近期记录中查看本次结果。')
            return run.status === 'notified' ? '运行完成，结果已发到主对话' : '本次运行 · ' + statuses[run.status]
          })}>立即运行</button>
          <button disabled={busy} className={smallButton} onClick={() => setEditor(s)}>编辑</button>
          <button disabled={busy} className={smallButton} onClick={() => void act(() => download(s.id))}>导出 SKILL.md</button>
          {s.linkedScheduleId && <button disabled={busy} className={smallButton} onClick={() => void act(async () => {
            await skillsApi.unbind(s.id); return s.linkedScheduleOwned === false ? '已解除绑定，原定时任务已保留' : '已解绑并移除代建任务'
          })}>{s.linkedScheduleOwned === false ? '仅解除绑定，保留原定时任务' : '解绑并移除代建任务'}</button>}
          <button disabled={busy} className="a-hover ml-auto rounded-xl p-2 text-xs text-[var(--a-err-text)]" onClick={() => setRemoving(s.id)}>删除</button>
        </div>
        {removing === s.id && <div className="a-warn flex flex-wrap items-center gap-3 rounded-xl p-3 text-sm">
          <span className="mr-auto">删除这张流程卡{s.linkedScheduleId ? s.linkedScheduleOwned === false ? '并保留原定时任务' : '及代建的定时任务' : ''}？</span>
          <button disabled={busy} onClick={() => setRemoving('')}>取消</button>
          <button disabled={busy} className={smallButton} onClick={() => void act(async () => {
            await skillsApi.remove(s.id); return '流程卡已删除'
          })}>确认删除</button>
        </div>}
        <History runs={runs.filter(run => run.skillId === s.id)} />
      </article>
    })}
    {editor && data && <Editor initial={editor} skills={data.skills} done={done} close={() => setEditor(undefined)} />}
  </section>
}

function Editor({ initial,skills,done,close }: {
  initial: PersonalSkillInput | 'import'; skills: PersonalSkillView[]; done: (text: string) => void; close: () => void
}) {
  const importing = initial === 'import'
  const seed = importing ? blank : initial
  const original = skills.find(s => s.id === seed.id)
  const linked = original?.linkedScheduleId
  const borrowed = original?.linkedScheduleOwned === false
  const current = useAssistantScheduleStore(s => s.items.find(item => item.id === linked))
  const friend = useFriendStore(s => !s.ownerConfirmed || s.account?.role === 'friend')
  const extensions = useAssistantConnectorsStore(s => s.extensions)
  const accounts = useAssistantConnectorsStore(s => s.emailAccounts).filter(a => a.status === 'connected' && a.hasAuthCode)
  const options = SKILL_BASE_CAPABILITIES.map(id => ({ id: String(id), name: capabilityNames[id] }))
  if (!friend) for (const ext of extensions.filter(e => e.enabled)) options.push({ id: 'mcp:' + ext.id, name: displayText(ext.name) })
  const [draft,setDraft] = useState(seed)
  const [markdown,setMarkdown] = useState('')
  const [sender,setSender] = useState(seed.mailFilter?.senderKeywords?.join('、') ?? '')
  const [subject,setSubject] = useState(seed.mailFilter?.subjectKeywords?.join('、') ?? '')
  const [limit,setLimit] = useState(String(seed.mailFilter?.dailyLimit ?? 5))
  const [screen,setScreen] = useState(seed.mailFilter?.screeningPrompt ?? '')
  const [ids,setIds] = useState(seed.mailFilter?.accountIds ?? [])
  const [rule,setRule] = useState<AssistantScheduleRule>(current?.rule ?? { repeat: 'weekly', weekday: 1, time: '09:00' })
  const [push,setPush] = useState(current?.push ?? false)
  const [changeTime,setChangeTime] = useState(!linked)
  const [error,setError] = useState<SkillFailure>()
  const [busy,setBusy] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const capabilities = draft.capabilities ?? []
  const patch = (update: Partial<PersonalSkillInput>) => setDraft(old => ({ ...old,...update }))
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  },[])

  async function submit() {
    setBusy(true)
    setError(undefined)
    try {
      function checkConflict(slug: string) {
        if (skills.some(s => s.slug === slug && s.id !== draft.id)) throw new SkillFailure('这个标识已有流程卡在用，请换一个标识。')
      }
      if (importing) {
        const info = inspectMarkdown(markdown)
        if (info.error !== undefined) throw new SkillFailure(info.error)
        checkConflict(info.slug)
        const saved = await skillsApi.import(markdown)
        done(saved.triggerMode === 'schedule' && !saved.linkedScheduleId ? '已导入，请编辑并绑定时间' : '已导入流程卡')
        return
      }
      const slug = draft.slug?.trim() || undefined
      if (!draft.name.trim()) throw new SkillFailure('请填写流程卡名称。')
      if (slug && (!/^[a-z0-9-]+$/u.test(slug) || slug === 'list')) throw new SkillFailure('标识只能用小写字母、数字和短横线，不能用保留名 list。')
      checkConflict(slug ?? slugOf(draft.name.trim()))
      if (!draft.summary.trim()) throw new SkillFailure('请填写适用场景。')
      if (!draft.instructions.trim()) throw new SkillFailure('请填写步骤正文。')
      const mailFilter = draft.triggerMode === 'mail' ? {
        senderKeywords: keywords(sender), subjectKeywords: keywords(subject), accountIds: ids,
        screeningPrompt: screen.trim(), dailyLimit: Number(limit),
      } : null
      if (mailFilter && !mailFilter.senderKeywords.length && !mailFilter.subjectKeywords.length)
        throw new SkillFailure('请至少填写一个发件人或主题关键词。')
      const input: PersonalSkillInput = { id: draft.id, name: draft.name, slug, summary: draft.summary,
        instructions: draft.instructions, enabled: draft.enabled, triggerMode: draft.triggerMode, mailFilter,
        capabilities: capabilities.filter(id => !friend || !id.startsWith('mcp:')) }
      if (input.triggerMode === 'mail' && (!Number.isInteger(+limit) || +limit < 1 || +limit > 20)) throw new SkillFailure('每日上限请填 1 到 20 之间的整数。')
      const bind = input.triggerMode === 'schedule' && changeTime
      if (bind && !nextAssistantOccurrence(rule,Date.now())) throw new SkillFailure('请设置有效的北京时间，单次运行需选择未来时间。')
      const saved = await skillsApi.save(input)
      if (bind) {
        try { await skillsApi.bind(saved.id, rule, push) }
        catch (e) {
          patch({ id: saved.id, slug: saved.slug })
          throw new SkillFailure('流程卡已保存，定时绑定未完成。请检查时间后重试。',skillError(e).detail)
        }
      }
      done(bind ? '已保存并绑定定时任务' : '流程卡已保存')
    } catch (e) { setError(skillError(e)) }
    finally { setBusy(false) }
  }
  return <dialog ref={dialog} aria-label={importing ? '导入流程卡' : '流程卡编辑器'}
    className="a-card a-text m-auto max-h-[90dvh] w-[min(94vw,590px)] rounded-3xl p-0 backdrop:bg-black/30"
    onCancel={e => { e.preventDefault(); if (!busy) close() }}>
    <form noValidate onChange={() => setError(undefined)} onSubmit={e => { e.preventDefault(); if (!busy) void submit() }}
      className="flex max-h-[89dvh] min-w-0 flex-col">
      <header className="a-border flex shrink-0 items-center justify-between border-b px-5 py-3">
        <h2 className="font-semibold">{importing ? '导入 SKILL.md' : draft.id ? '编辑流程卡' : '新建流程卡'}</h2>
        <button type="button" disabled={busy} className="a-hover rounded-xl p-2" onClick={close} aria-label="关闭编辑器">{shellIcon('close','size-4')}</button>
      </header>
      <div className="min-h-0 overflow-y-auto">
      <fieldset disabled={busy} className="a-text-2 min-w-0 space-y-4 px-5 py-4 text-sm">
        {importing ? <>
          <p>只导入文字步骤，不接受脚本和命令。定时流程需另行绑定时间。</p>
          <label className={smallButton + ' inline-block cursor-pointer'}>选择本地文件<input className="sr-only" type="file" accept=".md,text/markdown" onChange={async e => {
            const file = e.target.files?.[0]
            if (!file) return
            setBusy(true)
            try { setMarkdown(await file.text()) } catch { setError(new SkillFailure('文件读取失败，请重新选择。')) }
            finally { setBusy(false) }
          }} /></label>
          <label className="block">粘贴 SKILL.md<textarea rows={10} className={field} value={markdown} onChange={e => setMarkdown(e.target.value)} /></label>
        </> : <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label>名称<input className={field} maxLength={100} value={draft.name} onChange={e => patch({ name: e.target.value })} /></label>
            <label>标识<input className={field} placeholder="留空自动生成" value={draft.slug ?? ''} onChange={e => patch({ slug: e.target.value })} /></label>
          </div>
          <label className="block">一句话适用场景<input className={field} maxLength={200} value={draft.summary} onChange={e => patch({ summary: e.target.value })} /></label>
          <label className="block">步骤正文（Markdown）<textarea className={field} value={draft.instructions} rows={4} maxLength={8000} onChange={e => patch({ instructions: e.target.value })} /></label>
          <fieldset><legend>可用能力</legend>
            <div className="mt-2 flex flex-wrap gap-2">{options.map(o => <label className="a-surface-2 flex min-w-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs" key={o.id}>
              <input type="checkbox" checked={capabilities.includes(o.id)} onChange={() => patch({ capabilities: toggle(capabilities,o.id) })} />{o.name}
            </label>)}</div>
          </fieldset>
          <label className="block">触发方式<select className={field} value={draft.triggerMode}
            onChange={e => patch({ triggerMode: e.target.value as PersonalSkillInput['triggerMode'] })}>
            {Object.entries(triggerNames).map(([id,name]) => <option value={id} key={id}>{name}</option>)}
          </select></label>
          {linked && draft.triggerMode !== 'schedule' && <p className="a-warn rounded-xl p-2">{borrowed ? '仅解除绑定，保留原定时任务' : '解绑并移除代建任务'}</p>}
          {draft.triggerMode === 'schedule' && (changeTime ? <div className="a-surface-2 space-y-3 rounded-xl p-3">
            <p>北京时间{linked ? borrowed ? ' · 修改时间将新建任务，保留原定时任务' : ' · 保存后替换原定时任务' : ''}</p>
            <div className="grid grid-cols-2 gap-2">
              <label>频率<select className={field} value={rule.repeat} onChange={e => setRule({ time: '09:00', weekday: 1, monthDay: 1, ...rule,repeat: e.target.value as AssistantScheduleRule['repeat'] })}>
                {Object.entries({ daily: '每天', weekdays: '工作日', weekly: '每周', monthly: '每月', once: '仅一次' }).map(([id,name]) => <option key={id} value={id}>{name}</option>)}
              </select></label>
              {rule.repeat === 'weekly' && <label>星期<select className={field} value={rule.weekday} onChange={e => setRule({ ...rule,weekday: Number(e.target.value) })}>
                {Array.from('一二三四五六日').map((n,i) => <option key={n} value={i+1}>周{n}</option>)}
              </select></label>}
              {rule.repeat === 'monthly' && <label>每月几号<input type="number" min={1} max={31} className={field} value={rule.monthDay} onChange={e => setRule({ ...rule,monthDay: Number(e.target.value) })} /></label>}
              {rule.repeat === 'once' ? <label className="col-span-2">运行日期与时间<input type="datetime-local" className={field}
                defaultValue={rule.at ? new Date(rule.at + 28800000).toISOString().slice(0,16) : ''}
                onChange={e => setRule({ ...rule,at: Date.parse(e.target.value + ':00+08:00') })} /></label> :
                <label>运行时间<input type="time" className={field} value={rule.time} onChange={e => setRule({ ...rule,time: e.target.value })} /></label>}
            </div>
            <label><input type="checkbox" checked={push} onChange={e => setPush(e.target.checked)} /> 推送运行结果</label>
          </div> : <button className={smallButton} type="button" onClick={() => {
            if (current) { setRule(current.rule); setPush(current.push) }
            setChangeTime(true)
          }}>{current?.ruleText} · 修改定时设置</button>)}
          {draft.triggerMode === 'mail' && <div className="a-surface-2 space-y-3 rounded-xl p-3">
            <p>多个词用逗号分隔。发件人和主题都填时，两项都要匹配。</p>
            <label className="block">发件人关键词<input className={field} value={sender} onChange={e => setSender(e.target.value)} /></label>
            <label className="block">主题关键词<input className={field} value={subject} onChange={e => setSubject(e.target.value)} /></label>
            <label className="block">筛查提示<textarea className={field} maxLength={8000} value={screen} onChange={e => setScreen(e.target.value)} /></label>
            <label className="block">每日上限（1–20）<input className={field} type="number" min="1" max="20" value={limit} onChange={e => setLimit(e.target.value)} /></label>
            <p>{accounts.length ? '选择邮箱，留空使用全部已连邮箱' : '可先保存，连接邮箱后开始筛查。'}</p>
            {accounts.map(a => <label key={a.id} className="block"><input type="checkbox" checked={ids.includes(a.id)} onChange={() => setIds(toggle(ids,a.id))} /> {a.email}</label>)}
            {ids.some(id => !accounts.some(a => a.id === id)) && <label className="block"><input type="checkbox" checked onChange={() => setIds(ids.filter(id => accounts.some(a => a.id === id)))} /> 保留未连接的指定邮箱</label>}
          </div>}
        </>}
      </fieldset>
      </div>
      <footer className="a-border shrink-0 space-y-3 border-t px-5 py-3">
        {error && <ErrorBox error={error} />}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={busy} className={smallButton} onClick={close}>取消</button>
          <button disabled={busy} className={primary}>{busy ? '处理中…' : importing ? '确认导入' : '保存流程卡'}</button>
        </div>
      </footer>
    </form>
  </dialog>
}
