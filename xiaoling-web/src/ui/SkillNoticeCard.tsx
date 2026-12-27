import { useEffect, useState } from 'react'
import type { SkillNoticePayload, SkillRecordedWrite, PersonalSkillInput } from '../protocol/skill-contract.ts'
import { capabilityNames, displayText, skillError, skillsApi, triggerNames, useSkills, type SkillFailure } from '../store/personal-skills-store.ts'
import { useAssistantConnectorsStore } from '../store/assistant-connectors-store.ts'
import { ErrorBox } from './AssistantScheduleView.tsx'

export const smallButton = 'a-hover a-border-strong rounded-xl border px-3 py-2 text-xs font-medium disabled:opacity-50'
export const badge = 'a-surface-2 a-text-2 w-fit rounded-full px-2.5 py-1 text-xs'
const kinds = { todo: '待办', ledger: '账单', calendar: '日程' }

function WriteRow({ write: original }: { write: SkillRecordedWrite }) {
  const write = useSkills(s => s.receipts[original.writeId]) ?? original
  const conflict = write.undoConflict
  const missing = write.undoState === 'missing'
  const ready = useSkills(s => !!s.data && !s.loading && !s.error)
  const undone = useSkills(s => s.undone.has(write.writeId)) || write.undone
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState<SkillFailure>()
  async function undo() {
    setBusy(true)
    setError(undefined)
    try { await skillsApi.undo(write.writeId) }
    catch (e) { setError(skillError(e)) }
    finally { setBusy(false) }
  }
  return <li className="a-border border-t py-2">
    <div className="flex items-center gap-2">
      <span className={badge}>{kinds[write.kind]}</span>
      <span className="min-w-0 flex-1">{displayText(write.label)}</span>
      <button className={smallButton} disabled={busy || undone || !ready || !!conflict || missing} onClick={() => void undo()}>
        {conflict ? '未撤销' : missing ? '已不存在' : undone ? '已撤销' : busy ? '撤销中…' : '撤销'}
      </button>
    </div>
    {conflict && <div className="a-warn mt-2 rounded-xl p-2 text-xs">
      <p>{displayText(conflict.message)}</p>
      {conflict.diffs.map(d => <p key={d.field}>{d.field}　原值「{displayText(d.before)}」　现值「{displayText(d.after)}」</p>)}
    </div>}
    {write.undoNote && <p className="a-text-2 text-xs">{displayText(write.undoNote)}</p>}
    {error && !undone && <ErrorBox error={error} />}
  </li>
}

export function RunContent({ bullets, recordedWrites, runId }: Pick<SkillNoticePayload,'bullets'|'recordedWrites'|'runId'>) {
  const latest = useSkills(s => s.runs.find(r => r.id === runId))
  const writes = latest?.recordedWrites ?? recordedWrites ?? []
  return <>
    {!!bullets?.length && <ul className="a-text-2 list-disc pl-5">{bullets.map((b,i) => <li key={i}>{displayText(b)}</li>)}</ul>}
    {!!writes.length && <div className="mt-2"><p className="a-text-2 mb-2 text-xs">自动新增</p>
      <ul>{writes.map(write => <WriteRow key={write.writeId} write={write} />)}</ul>
    </div>}
  </>
}

export function SkillNoticeCard({ notice, open }: { notice: SkillNoticePayload; open?: (id: string) => void }) {
  const { data,refresh,error } = useSkills()
  const [failure,setFailure] = useState<SkillFailure>()
  const [busy,setBusy] = useState(false)
  useEffect(() => { void refresh() }, [notice,refresh])
  const skill = data?.skills.find(s => s.id === notice.skillId)
  async function disable() {
    if (!skill) return
    setBusy(true)
    setFailure(undefined)
    try { await skillsApi.toggle(skill.id,false) }
    catch (e) { setFailure(skillError(e)) }
    finally { setBusy(false) }
  }
  return <section data-testid="skill-notice" data-kind={notice.kind}
    className="a-card a-text w-full min-w-0 space-y-2 rounded-2xl p-4 text-sm leading-relaxed [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="a-text-2 text-xs">流程卡 · {{ created: '已创建', updated: '已更新', executed: '执行结果' }[notice.kind]}</span>
      <span className={badge}>{triggerNames[notice.triggerMode]}</span>
    </div>
    <h3 className="text-base font-semibold">{displayText(notice.name)}</h3>
    <p>{displayText(notice.summary)}</p>
    {notice.kind === 'executed' ? <RunContent {...notice} /> :
      <div className="flex flex-wrap gap-2">
        {skill && open && <button className={smallButton} onClick={() => open(skill.id)}>去编辑</button>}
        <button disabled={!skill?.enabled || busy} className={smallButton} onClick={() => void disable()}>
          {!data ? '读取中…' : !skill ? '已删除' : !skill.enabled ? '已停用' : busy ? '处理中…' : '停用'}
        </button>
      </div>}
    {(failure || error) && <ErrorBox error={(failure ?? error)!} onRetry={() => { setFailure(undefined); void refresh() }} />}
  </section>
}

export function SkillApproval({ input }: { input: PersonalSkillInput }) {
  const accounts = useAssistantConnectorsStore(s => s.emailAccounts)
  const extensions = useAssistantConnectorsStore(s => s.extensions)
  const filter = input.mailFilter
  const names = input.capabilities?.map(id => capabilityNames[id] ?? extensions.find(e => 'mcp:' + e.id === id)?.name ?? '远程服务')
  return <div data-testid="skill-approval" className="space-y-2 text-sm leading-5">
    <h3 className="a-text font-semibold">保存流程卡「{displayText(input.name)}」 · {triggerNames[input.triggerMode ?? 'manual']}</h3>
    <p className="a-warn rounded-xl px-3 py-2">因本轮读取过外部资料，需你确认后才保存</p>
    <p>{displayText(input.summary)}</p>
    <p>可用能力　{displayText(names?.join('、') || '仅对话')}</p>
    {filter && <div className="a-surface-2 rounded-xl p-3">
      <p>邮箱　{displayText(filter.accountIds?.map(id => accounts.find(a => a.id === id)?.email ?? '指定邮箱').join('、') || '全部已连邮箱')}</p>
      <p>发件人　{displayText(filter.senderKeywords?.join('、') || '不限')}</p>
      <p>主题　{displayText(filter.subjectKeywords?.join('、') || '不限')}</p>
      <p>每天最多 {filter.dailyLimit} 次</p>
      {filter.screeningPrompt && <p>筛查要求　{displayText(filter.screeningPrompt)}</p>}
    </div>}
    <p className="a-text font-medium">步骤预览</p>
    <p className="max-h-52 overflow-y-auto whitespace-pre-wrap">{displayText(input.instructions)}</p>
  </div>
}
