import { randomUUID } from 'node:crypto'
import { codeMail, mailRule, redactConnectorText, wrapExternalUntrustedData,
  type EmailAccountView, type InboxMail } from '@personal/assistant-connectors'
import type { AssistantScheduleRule } from '@personal/assistant-schedule/contract'
import { AssistantSkillsStore } from './store.ts'
import { normalizeSkill, parsePersonalSkillMarkdown, serializePersonalSkillMarkdown, SkillInputError, STARTER_SKILL_TEMPLATES,
  type PersonalSkillInput, type PersonalSkillRunView, type PersonalSkillView, type SkillMailScreenResult,
  type SkillNoticePayload, type SkillRecordedWrite, type SkillWorkerResult } from './contract.ts'

type Account = Pick<EmailAccountView, 'id' | 'accountEpoch'>
type Head = { uid: number; validity: string; messages: InboxMail[] }
type Notify = (notice: SkillNoticePayload, title: string) => Promise<void> | void
export interface MailSkillDeps {
  signal?: AbortSignal
  baselineOnly?: boolean
  screenMail?: (input: { skill: PersonalSkillView; data: string }) => Promise<SkillMailScreenResult>
  runMailSkill: (input: { skill: PersonalSkillView; mail: InboxMail; data: string }) => Promise<SkillWorkerResult>
  notify: Notify
}
export interface SkillScheduleBinding { skillId: string; scheduleId?: string; rule?: AssistantScheduleRule; push?: boolean }
export interface AssistantSkillsOptions {
  dbPath: string
  now?: () => number
  isFriendMode?: boolean
  mailAvailable?: () => boolean
  onMailEnabled?: () => void
  onRemoveSchedule?: (id: string) => void
  bindSchedule?: (binding: SkillScheduleBinding, skill: PersonalSkillView) => Promise<string>
  runSkill?: (skill: PersonalSkillView) => Promise<SkillWorkerResult>
  notify?: Notify
  undo?: (write: SkillRecordedWrite) => Promise<void>
}
const dayOf = (ms: number) => new Date(ms + 8 * 3600000).toISOString().slice(0,10)
const matches = (keywords: string[], text: string) => keywords.some(k => text.toLowerCase().includes(k.toLowerCase()))
function mailData(mail: InboxMail) {
  const clean = (text: string) => codeMail.test(text) ? '含验证码，已隐藏' : redactConnectorText(text)
    .replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+|\d{4,}/giu, '…').slice(0,500)
  return wrapExternalUntrustedData('收件箱新邮件', JSON.stringify({ from: clean(mail.from), subject: clean(mail.subject), preview: clean(mail.preview ?? '') }))
}
export function skillNotice(skill: PersonalSkillView, kind: SkillNoticePayload['kind'], turn: number | null, createdAt: number): SkillNoticePayload {
  return { kind, skillId: skill.id, slug: skill.slug, name: skill.name, triggerMode: skill.triggerMode, summary: skill.summary, turn, createdAt }
}

export class AssistantSkillsService {
  private readonly store: AssistantSkillsStore
  private readonly options: AssistantSkillsOptions
  private readonly now: () => number
  private readonly friend: boolean
  private readonly undoing = new Set<string>()
  private readonly running = new Set<Promise<PersonalSkillRunView>>()
  private readonly pending = new Map<string, Promise<{ handledUids: Set<number> }>>()

  constructor(options: AssistantSkillsOptions) {
    this.store = new AssistantSkillsStore(options.dbPath)
    this.options = options
    this.now = options.now ?? Date.now
    this.friend = options.isFriendMode === true || process.env.AGENT_FRIEND_MODE === '1'
  }
  close() { this.store.close() }
  async drain() { await Promise.allSettled([...this.running,...this.pending.values()]) }
  bootstrap() {
    return { skills: this.list(), templates: STARTER_SKILL_TEMPLATES, recentRuns: this.listRuns(), mailAvailable: this.options.mailAvailable?.() ?? false }
  }
  private visible(s: PersonalSkillView) {
    if (this.friend) s.capabilities = s.capabilities.filter(c => !c.startsWith('mcp:'))
    return s
  }
  list() { return this.store.skills().map(s => this.visible(s)) }
  get(idOrSlug: string): PersonalSkillView | undefined {
    const skill = this.store.skills({ by: 'id', value: idOrSlug })[0] ?? this.store.skills({ by: 'slug', value: idOrSlug })[0]
    return skill && this.visible(skill)
  }
  private require(id: string) {
    const skill = this.get(id)
    if (!skill) throw new SkillInputError('找不到这张流程卡。')
    return skill
  }
  save(input: PersonalSkillInput) {
    const current = input?.id ? this.require(input.id) : undefined
    const normalized = normalizeSkill({ ...current, ...input }, this.friend)
    const existing = this.get(normalized.slug)
    if (current && existing && current.id !== existing.id) throw new SkillInputError('这个标识已被另一张流程卡使用。')
    const old = current ?? existing
    const now = this.now()
    const row: PersonalSkillView = {
      id: 'skill_' + randomUUID(), linkedScheduleId: null, lastRunAt: null, lastRunStatus: null, lastRunSummary: null,
      createdAt: now, ...old, ...normalized, enabled: input.enabled ?? old?.enabled ?? true, updatedAt: now, version: (old?.version ?? 0) + 1,
    }
    if (row.linkedScheduleId && row.triggerMode !== 'schedule') {
      this.options.onRemoveSchedule?.(row.linkedScheduleId)
      row.linkedScheduleId = null
    }
    this.store.save(row)
    this.clearInactive()
    if (row.enabled && row.triggerMode === 'mail') this.options.onMailEnabled?.()
    return row
  }
  toggle(id: string, enabled: boolean) {
    if (typeof enabled !== 'boolean') throw new SkillInputError('请指定启用或停用。')
    return this.save({ ...this.require(id),enabled })
  }
  remove(id: string) {
    const skill = this.require(id)
    if (skill.linkedScheduleId) this.options.onRemoveSchedule?.(skill.linkedScheduleId)
    this.store.remove(skill.id)
    this.clearInactive()
    return skill
  }
  importMarkdown(markdown: string) { return this.save(parsePersonalSkillMarkdown(markdown)) }
  exportMarkdown(id: string) { return serializePersonalSkillMarkdown(this.require(id)) }
  listRuns(skillId?: string, limit?: number) { return this.store.runs(skillId,limit) }
  findByScheduleId(id: string) {
    const skill = this.store.skills({ by: 'linked_schedule_id', value: id })[0]
    return skill && this.visible(skill)
  }
  linkSchedule(skillId: string, scheduleId: string) {
    const skill = this.require(skillId)
    const linked = scheduleId && this.findByScheduleId(scheduleId)
    if (!scheduleId || (linked && linked.id !== skill.id))
      throw new SkillInputError('请选择尚未关联的定时任务。')
    if (skill.linkedScheduleId && skill.linkedScheduleId !== scheduleId) this.options.onRemoveSchedule?.(skill.linkedScheduleId)
    const row = { ...skill, triggerMode: 'schedule' as const, mailFilter: null, linkedScheduleId: scheduleId, updatedAt: this.now(), version: skill.version + 1 }
    this.store.save(row)
    this.clearInactive()
    return row
  }
  async bindSchedule(input: SkillScheduleBinding) {
    const skill = this.require(input.skillId)
    const id = await this.options.bindSchedule?.(input,skill) ?? input.scheduleId
    if (!id) throw new SkillInputError('请先选择定时任务或设置时间。')
    try { return this.linkSchedule(skill.id,id) }
    catch (error) {
      if (!input.scheduleId) this.options.onRemoveSchedule?.(id)
      throw error
    }
  }
  unlinkSchedule(scheduleId: string) {
    const skill = this.findByScheduleId(scheduleId)
    if (skill) this.store.save({ ...skill, linkedScheduleId: null, updatedAt: this.now(), version: skill.version + 1 })
  }
  unbindSchedule(skillId: string) {
    const skill = this.require(skillId)
    if (skill.linkedScheduleId) {
      this.options.onRemoveSchedule?.(skill.linkedScheduleId)
      this.unlinkSchedule(skill.linkedScheduleId)
    }
    return this.require(skill.id)
  }
  findWrite(writeId: string) { return this.store.findWrite(writeId) }
  markWriteUndone(writeId: string) { return this.store.markWriteUndone(writeId) }
  async undoWrite(writeId: string) {
    const write = this.findWrite(writeId)
    if (!write || write.undone || this.undoing.has(writeId) || !this.options.undo) throw new SkillInputError('这条记录不存在或已经撤销。')
    this.undoing.add(writeId)
    try {
      await this.options.undo(write)
      this.markWriteUndone(writeId)
      return { write: this.findWrite(writeId), recentRuns: this.listRuns(undefined,200) }
    } finally { this.undoing.delete(writeId) }
  }
  buildL1Directory() {
    const cards = this.list().filter(s => s.enabled)
    if (!cards.length) return ''
    return '流程卡 load_skill("skill:<slug>") ' + cards.slice(0,20)
      .map(s => [s.slug,s.name.slice(0,32),s.triggerMode,s.summary.slice(0,48)].join(' ').replace(/\s+/gu,' ')).join('；')
      + (cards.length > 20 ? '；更多 load_skill("skill:list")' : '')
  }

  private async execute(skill: PersonalSkillView, source: PersonalSkillRunView['triggerSource'], work: () => Promise<SkillWorkerResult>,
    notify: Notify | undefined, id = 'run_' + randomUUID(), mailUid: number | null = null) {
    const record = (status: PersonalSkillRunView['status'], summary: string, bullets: string[] = [], recordedWrites: SkillRecordedWrite[] = []) =>
      this.store.record({ id, skillId: skill.id, triggerSource: source, status, summary, bullets, recordedWrites, mailUid, createdAt: this.now() })
    if (!skill.enabled) return record('skipped','流程卡已停用，本次跳过。')
    let result: SkillWorkerResult
    try { result = await work() } catch { return record('failed','本次执行未完成，请稍后重试。') }
    if (result.action === 'silent') return record('silent',result.reason || result.summary || '没有需要提醒的事项。',[],result.recordedWrites)
    const run = record('notified',result.summary,result.bullets,result.recordedWrites)
    await notify?.({ ...skillNotice(skill,'executed',null,run.createdAt), runId: id, summary: run.summary, bullets: run.bullets,
      recordedWrites: run.recordedWrites },result.title)
    return run
  }
  runNow(id: string, source: 'manual' | 'schedule' = 'manual') {
    const skill = this.require(id)
    const run = this.execute(skill,source,async () => {
      if (!this.options.runSkill) throw new SkillInputError('执行服务暂不可用。')
      return this.options.runSkill(skill)
    },this.options.notify).finally(() => this.running.delete(run))
    this.running.add(run)
    return run
  }
  private active(accountId: string) {
    return this.list().filter(s => s.enabled && s.triggerMode === 'mail' && s.mailFilter &&
      (!s.mailFilter.accountIds?.length || s.mailFilter.accountIds.includes(accountId)))
  }
  private clearInactive() { this.store.clearInactive(id => this.hasActiveMailSkills(id)) }
  hasActiveMailSkills(accountId: string) { return this.active(accountId).length > 0 }
  getSkillMailCursor(account: Account) { return this.store.cursor(account.id,account.accountEpoch) ?? null }

  processNewMails(account: Account, head: Head, deps: MailSkillDeps) {
    // 同一邮箱顺序推进。不同邮箱可并行，日限额与认领在同一写事务复查。
    const previous = this.pending.get(account.id)
    const next = (previous ?? Promise.resolve()).catch(() => undefined).then(() => this.poll(account,head,deps))
      .finally(() => { if (this.pending.get(account.id) === next) this.pending.delete(account.id) })
    this.pending.set(account.id,next)
    return next
  }
  private async poll(account: Account, head: Head, deps: MailSkillDeps) {
    const handledUids = new Set<number>()
    const { id: accountId, accountEpoch } = account
    const cards = this.active(accountId)
    if (!cards.length || !head.validity || !Number.isSafeInteger(head.uid) || head.uid < 0) return { handledUids }
    const cursor = this.getSkillMailCursor(account)
    const baseline = !cursor || cursor.validity !== head.validity
    if (deps.baselineOnly && !baseline) return { handledUids }
    const seen = new Set<number>()
    let retryFrom: number | undefined
    for (const mail of baseline ? [] : [...head.messages].sort((a,b) => a.uid-b.uid)) {
      if (!Number.isSafeInteger(mail.uid) || mail.uid > head.uid || seen.has(mail.uid)) continue
      seen.add(mail.uid)
      for (const skill of cards) {
        deps.signal?.throwIfAborted()
        const key = { skillId: skill.id,accountId,accountEpoch,uidValidity: head.validity,mailUid: mail.uid }
        const stage = this.store.stage(key)
        if (stage === 'notified') handledUids.add(mail.uid)
        if (stage || mail.uid <= cursor!.uid) continue
        const filter = skill.mailFilter!
        if (filter.senderKeywords.length ? !matches(filter.senderKeywords,mail.from) : mailRule(mail,'') === 'ad') continue
        if (filter.subjectKeywords.length && !matches(filter.subjectKeywords,mail.subject)) continue
        if (this.store.count(skill.id,dayOf(this.now())) >= filter.dailyLimit || this.get(skill.id)?.version !== skill.version) continue
        const data = mailData(mail)
        let screen: SkillMailScreenResult
        try {
          screen = !this.friend && deps.screenMail ? await deps.screenMail({ skill,data }) : { match: true }
        } catch {
          // 无法验证时不执行，也不吞掉普通提醒。保留该封之前的水位，后续已认领的信由唯一键去重。
          deps.signal?.throwIfAborted()
          retryFrom ??= mail.uid
          continue
        }
        deps.signal?.throwIfAborted()
        if (this.get(skill.id)?.version !== skill.version) continue
        const createdAt = this.now()
        const id = 'run_' + randomUUID()
        if (!this.store.claim({ ...key,id,createdAt,beijingDay: dayOf(createdAt),stage: screen.match === true ? 'running' : 'filtered_llm',
          reason: screen.match ? '' : redactConnectorText(screen.reason ?? '').slice(0,200),summary: '',recordedWrites: [] },filter.dailyLimit)
          || screen.match !== true) continue
        const run = await this.execute(skill,'mail',() => deps.runMailSkill({ skill,mail,data }),deps.notify,id,mail.uid)
        if (run.status === 'notified') handledUids.add(mail.uid)
      }
    }
    deps.signal?.throwIfAborted()
    const nextUid = retryFrom === undefined ? head.uid : retryFrom - 1
    if (this.hasActiveMailSkills(accountId)) this.store.advance(accountId,accountEpoch,head.validity,nextUid,this.now())
    return { handledUids }
  }
}
