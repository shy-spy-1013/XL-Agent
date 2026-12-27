import { create } from 'zustand'
import { rpc } from '../protocol/rpc.ts'
import type { PersonalSkillInput, PersonalSkillView, PersonalSkillRunView, SkillRecordedWrite } from '../protocol/skill-contract.ts'
import type { AssistantScheduleRule } from '@personal/assistant-schedule/contract'

type Snapshot = { skills: PersonalSkillView[]; templates: PersonalSkillInput[]; recentRuns: PersonalSkillRunView[]; mailAvailable: boolean }
type Undo = { status: 'undone' | 'conflict' | 'missing'; conflict?: SkillRecordedWrite['undoConflict']; write: SkillRecordedWrite; recentRuns: PersonalSkillRunView[] }
export const triggerNames = { manual: '对话按需', schedule: '定时自动跑', mail: '新邮件触发' }
export const capabilityNames: Record<string,string> = {
  daily: '待办与记账', clippings: '剪藏', schedule: '定时任务', watches: '事件追踪',
  'mail-steward': '邮箱', 'cloud-drive': '网盘', calendar: '日历', browser: '浏览网页', files: '文件',
}

export function displayText(value: string) {
  return value.replace(/(?:skill|run|write|mail|todo|ledger|evt|cal|apr|task|mem)_[\w-]+|\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b|(?:writeId|skillId|runId)\s*[:=]?\s*[\w-]*/giu,'（编号已隐藏）')
    .replace(/(?:bearer\s+|(?:token|api[_-]?key|secret|password)\s*[:=]\s*|\bsk-)[^\s]+/giu,'（凭证已隐藏）')
    .replace(/\{\s*"[^"]+"\s*:[\s\S]*\}|\[\s*"[^"\n]*"(?:\s*,\s*"[^"\n]*")*\s*\]|\b\w*Error:[^\n]*|(?:^|\n)\s*at \S+.*(?:\(|:\d+:\d+).*/gu,'（技术信息已隐藏）')
}
export class SkillFailure extends Error {
  detail: string
  constructor(message: string, detail = '请检查填写内容。') {
    super(message)
    this.detail = detail
  }
}
export function skillError(e: unknown) {
  return e instanceof SkillFailure ? e : new SkillFailure('暂时无法完成，请稍后重试。','请求未完成，请检查网络连接。')
}
async function call<T>(method: string, args: Record<string,unknown> = {}) {
  const result = await rpc<T>('bus/assistantSkills' + method, args)
  if (!result.ok) {
    const code = result.error?.code ?? ''
    throw new SkillFailure('操作没有完成，请刷新后重试。', /^[A-Z_]{2,48}$/u.test(code) ? code : '请求未成功，状态 ' + result.status)
  }
  return result.value
}

type State = {
  data?: Snapshot
  error?: SkillFailure
  // 邮件凭据可能比通用历史保存更久，撤销回执也要按写入编号合并。
  receipts: Record<string, SkillRecordedWrite>
  undone: ReadonlySet<string>
  runs: PersonalSkillRunView[]
  loading: boolean
  refresh: () => Promise<void>
}
let pending: Promise<void> | undefined
let revision = 0
export const useSkills = create<State>(set => ({
  loading: false, runs: [], receipts: {}, undone: new Set(),
  refresh() {
    if (pending) return pending
    const version = revision
    set({ loading: true, error: undefined })
    pending = Promise.all([call<Snapshot>('Bootstrap'), call<PersonalSkillRunView[]>('ListRuns',{ limit: 200 })])
      .then(([data,runs]) => { if (version === revision) set({ data,runs }) })
      .catch(e => { if (version === revision) set({ error: skillError(e) }) })
      .finally(() => { pending = undefined; set({ loading: false }) })
    return pending
  },
}))

async function mutate<T>(method: string, args: Record<string,unknown>) {
  const result = await call<T>(method,args)
  revision++
  if (pending) await pending
  await useSkills.getState().refresh()
  return result
}

export const skillsApi = {
  save: (input: PersonalSkillInput) => mutate<PersonalSkillView>('Save',{ input }),
  toggle: (id: string, enabled: boolean) => mutate<PersonalSkillView>('Toggle',{ id, enabled }),
  remove: (id: string) => mutate<PersonalSkillView>('Remove',{ id }),
  import: (markdown: string) => mutate<PersonalSkillView>('ImportMarkdown',{ markdown }),
  export: (id: string) => call<string>('ExportMarkdown',{ id }),
  bind: (skillId: string, rule: AssistantScheduleRule, push: boolean) =>
    mutate<PersonalSkillView>('BindSchedule',{ input: { skillId, rule, push } }),
  unbind: (skillId: string) => mutate<PersonalSkillView>('UnbindSchedule',{ skillId }),
  run: (id: string) => mutate<PersonalSkillRunView>('RunNow',{ id }),
  async undo(writeId: string) {
    try {
      const { status, conflict, recentRuns, write } = await call<Undo>('UndoWrite',{ writeId })
      revision++
      useSkills.setState(state => ({
        receipts: { ...state.receipts, [writeId]: { ...write, undoState: status, undoConflict: conflict ?? write.undoConflict } },
        runs: recentRuns, undone: status === 'undone' && write.undone ? new Set(state.undone).add(write.writeId) : state.undone,
      }))
    } finally {
      // 另一个设备可能已经撤销，失败也要重新核对。
      if (pending) await pending
      await useSkills.getState().refresh()
    }
  },
}
