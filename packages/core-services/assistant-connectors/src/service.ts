import {
  buildPhotoArchivePairPaths, containsSensitiveSecret, PHOTO_EXTENSIONS, type SessionImage,
  buildClippingDrivePath, renderClippingMarkdown, type ClippingInput, type AssistantClippingsService,
} from '@personal/assistant-clippings'
import { createHash, randomInt, randomUUID } from 'node:crypto'
import {
  DRIVE_TRASH, resolveDriveTrashDir, MAX_DRIVE_BYTES, JIANGUOYUN_WEBDAV_PRESET, normalizeDrivePath, isInsideDriveSafeFolder, wrapExternalUntrustedData,
  type CloudDriveEntry, type DriveFileStat, type CloudDriveAccountView, type UpsertCloudDriveAccountInput, type CloudDriveTestResult, type CloudDriveReadResult, type ExternalWritePreview,
  DEFAULT_APPROVAL_TTL_MS,
  DEFAULT_TASK_APPROVAL_TTL_MS,
  findEmailPreset,
  redactConnectorText,
  type ApprovalTicketView, type LocalActionApprovalPlan,
  type AssistantConnectorsRpcPort,
  type CleanupMailGroup,
  type ConnectorsBootstrapResponse,
  type EmailAccountView,
  type EmailMessageDetail,
  type EmailMessageSummary,
  type EmailTestResult,
  type ExternalExtensionView,
  type UpsertEmailAccountInput,
} from './contract.ts'
import { EmailOutcomeUnknownError, ImapSmtpEmailTransport, isAuthFailureError, type EmailTransport, type InboxMail } from './email-client.ts'
import { isPromoEmail, mailLine, mailRule, type MailClassifier, type MailDigest } from './mail-notices.ts'
import { ConnectorSecretVault } from './secret-vault.ts'
import { buildConnectedSkillsL1Directory, loadSkillDocument } from './skills.ts'
import { remoteMcp } from './mcp-remote.ts'
import type { ExtensionInput, RemoteTool } from './contract.ts'
import { externalUrl, validateExternalHost } from './ssrf.ts'
import { evaluateConnectorAction, isTurnTainted, type TurnApprovalGuardState } from './approval-policy.ts'
import { WebDavCloudDriveTransport, checkDriveFile, driveStatus, isDriveAuthFailure, type CloudDriveTransport, type DriveCredentials } from './drive-client.ts'
import { type StoredApprovalPayload, AssistantApprovalsStore, AssistantConnectorsStore, identityHash, emailSecretRef } from './store.ts'

const changedDriveFile = '网盘文件已变化，保留现版本，请重新确认。'
const driveStat = ({ size, etag, modified }: CloudDriveEntry): DriveFileStat => ({ size, etag, modified })

function verifyDriveVersion(entry: CloudDriveEntry | null, digest?: string, stat?: DriveFileStat) {
  if ((entry ? digestOf(entry) : undefined) !== digest || (stat && (!entry ||
      entry.size !== stat.size || entry.etag !== stat.etag || entry.modified !== stat.modified))) {
    throw new AssistantConnectorError(changedDriveFile)
  }
}

export class AssistantConnectorError extends Error {
  readonly code: string

  constructor(message: string, code = 'invalid') {
    super(message)
    this.name = 'AssistantConnectorError'
    this.code = code
  }
}

interface CleanupProposal extends TaskProposal {
  sessionId: string
  accountId?: string
  folder?: string
  limit?: number
  precomputedMessages?: readonly EmailMessageSummary[]
}

interface TaskProposal {
  taskId?: string | null
  taskAttempt?: number
  signal?: AbortSignal
}

interface DriveWrite extends TaskProposal {
  sessionId: string
  isScheduledRun: boolean
  explicitUserIntent: boolean
  guard: TurnApprovalGuardState
  batch?: boolean
}

const parentPath = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/'
const driveRef = (a: CloudDriveAccountView) => a.id + ':' + a.accountEpoch

export interface AssistantConnectorsServiceOptions {
  readonly markTurnTainted?: (sessionId: string) => void
  readonly isFriendMode?: boolean
  readonly allowPrivateBaseUrl?: boolean
  readonly executeCalendar?: (data: unknown, sessionId: string) => Promise<string>
  readonly clippings?: Pick<AssistantClippingsService, 'saveRecord'>
  readonly driveTransport?: CloudDriveTransport
  readonly parseAttachment?: (name: string, bytes: Uint8Array) => Promise<string>
  readonly executeLocalAction?: (plan: LocalActionApprovalPlan, sessionId: string, taskId: string | null) => Promise<string>
  readonly parseDriveDocument?: (name: string, bytes: Uint8Array) => Promise<string>
  readonly readSessionImage?: (sessionId: string, attachmentId: string) => Promise<SessionImage | undefined>
  readonly readSessionFile?: (sessionId: string, fileId: string) => Promise<Uint8Array | undefined>
  readonly masterKey?: string | Buffer | null
  readonly taskActionNo?: (taskId: string) => number
  readonly restoreTaskApproval?: (taskId: string, attempt: number, title: string) => void
  readonly canAcceptTaskApproval?: (taskId: string, attempt: number) => boolean
  readonly canResolveTaskApproval?: (taskId: string, attempt: number) => boolean
  readonly onApprovalUndone?: (ticket: ApprovalTicketView, deviceId: string | null) => void | Promise<void>
  readonly onAccountInvalidated?: (ticket: ApprovalTicketView) => void | Promise<void>
  readonly connectorsDbPath: string
  readonly approvalsDbPath: string
  readonly secretsPath: string
  readonly now?: () => number
  readonly approvalTtlMs?: number
  readonly taskApprovalTtlMs?: number
  readonly expirySweepIntervalMs?: number
  readonly allowTestHosts?: boolean
  readonly emailTransport?: EmailTransport
  readonly hasActiveMailSkills?: (accountId: string) => boolean
  readonly getSkillMailCursor?: (account: EmailAccountView) => { uid: number; validity: string } | null
  readonly onMailPolled?: (input: { account: EmailAccountView; head: { uid: number; validity: string; messages: InboxMail[] }
    baselineOnly: boolean; signal: AbortSignal }) => Promise<{ handledUids: Set<number> }>
  readonly mailPollIntervalMs?: number
  readonly mailClassifier?: MailClassifier
  readonly mailClassifierTimeoutMs?: number
  readonly prepareMailNotice?: () => Promise<{
    append(digest: MailDigest): void
    notify(digest: MailDigest): Promise<void>
  }>
  readonly onApprovalCreated?: (ticket: ApprovalTicketView) => void | Promise<void>
  readonly onApprovalResolved?: (ticket: ApprovalTicketView, deviceId: string | null) => void | Promise<void>
  readonly onApprovalsSuperseded?: (ticketIds: readonly string[]) => void | Promise<void>
  readonly onApprovalsExpired?: (tickets: readonly ApprovalTicketView[]) => void | Promise<void>
  readonly onError?: (error: unknown) => void
}

function digestOf(obj: unknown): string {
  return createHash('sha256').update(JSON.stringify(obj)).digest('hex').slice(0, 24)
}

function formatApprovalSummary(plan: LocalActionApprovalPlan): string {
  return plan.summaryLines.map(line => line.replace(/[\r\n\u2028\u2029]+/gu, ' ').slice(0, 300)).join('\n')
}

function formatShortDate(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '时间未知'
  const diffDays = Math.floor((Date.now() - ms) / 86_400_000)
  if (diffDays <= 0) return '今天'
  if (diffDays === 1) return '昨天'
  if (diffDays <= 7) return '本周'
  const date = new Date(ms)
  return `${date.getMonth() + 1}/${date.getDate()}`
}

export class AssistantConnectorsService implements AssistantConnectorsRpcPort {
  private readonly options: Pick<AssistantConnectorsServiceOptions,
    'taskActionNo' | 'restoreTaskApproval' | 'canAcceptTaskApproval' | 'canResolveTaskApproval' | 'onApprovalUndone' | 'onAccountInvalidated'>
  private readonly store: AssistantConnectorsStore
  private readonly approvals: AssistantApprovalsStore
  private readonly vault: ConnectorSecretVault
  private readonly drive: CloudDriveTransport
  private readonly driveOptions: Pick<AssistantConnectorsServiceOptions, 'parseDriveDocument' | 'readSessionFile' | 'readSessionImage' | 'clippings'>
  private readonly emailTransport: EmailTransport
  private readonly nowFn: () => number
  private readonly approvalTtlMs: number
  private readonly taskApprovalTtlMs: number
  private readonly expirySweepIntervalMs: number
  private readonly allowTestHosts: boolean
  private readonly onApprovalCreated: AssistantConnectorsServiceOptions['onApprovalCreated']
  private readonly onApprovalResolved: AssistantConnectorsServiceOptions['onApprovalResolved']
  private readonly onApprovalsSuperseded: AssistantConnectorsServiceOptions['onApprovalsSuperseded']
  private readonly onApprovalsExpired: AssistantConnectorsServiceOptions['onApprovalsExpired']
  private readonly onError: AssistantConnectorsServiceOptions['onError']
  private readonly searches = new Map<AbortController, string>()
  private readonly pendingCallbacks = new Set<Promise<void>>()
  private readonly parseAttachment: AssistantConnectorsServiceOptions['parseAttachment']
  private readonly executeLocalAction: AssistantConnectorsServiceOptions['executeLocalAction']
  private readonly mailOptions: Pick<AssistantConnectorsServiceOptions,
    'hasActiveMailSkills' | 'getSkillMailCursor' | 'onMailPolled' | 'mailPollIntervalMs' | 'mailClassifier' | 'mailClassifierTimeoutMs' | 'prepareMailNotice'>
  private mailTimer?: NodeJS.Timeout
  private mailRun?: Promise<void>
  private mailStop = new AbortController()
  private readonly pendingBaselines = new Set<string>()
  private expiryTimer: NodeJS.Timeout | undefined

  private readonly markTurnTainted: AssistantConnectorsServiceOptions['markTurnTainted']
  private readonly friendMode: boolean
  private readonly allowPrivateBaseUrl: boolean
  private readonly executeCalendar: AssistantConnectorsServiceOptions['executeCalendar']

  constructor(options: AssistantConnectorsServiceOptions) {
    this.markTurnTainted = options.markTurnTainted
    this.friendMode = options.isFriendMode === true || process.env.AGENT_FRIEND_MODE === '1'
    this.allowPrivateBaseUrl = options.allowPrivateBaseUrl === true
    this.executeCalendar = options.executeCalendar
    this.parseAttachment = options.parseAttachment
    this.executeLocalAction = options.executeLocalAction
    this.mailOptions = {
      hasActiveMailSkills: options.hasActiveMailSkills, getSkillMailCursor: options.getSkillMailCursor, onMailPolled: options.onMailPolled,
      mailPollIntervalMs: options.mailPollIntervalMs, mailClassifier: options.mailClassifier,
      mailClassifierTimeoutMs: options.mailClassifierTimeoutMs, prepareMailNotice: options.prepareMailNotice,
    }
    this.nowFn = options.now ?? (() => Date.now())
    this.approvalTtlMs = options.approvalTtlMs ?? DEFAULT_APPROVAL_TTL_MS
    this.taskApprovalTtlMs = options.taskApprovalTtlMs ?? DEFAULT_TASK_APPROVAL_TTL_MS
    this.expirySweepIntervalMs = options.expirySweepIntervalMs === undefined
      ? 60_000
      : Math.max(0, Math.trunc(options.expirySweepIntervalMs))
    this.allowTestHosts = options.allowTestHosts === true
    this.options = {
      taskActionNo: options.taskActionNo,
      restoreTaskApproval: options.restoreTaskApproval,
      canAcceptTaskApproval: options.canAcceptTaskApproval,
      canResolveTaskApproval: options.canResolveTaskApproval,
      onApprovalUndone: options.onApprovalUndone,
      onAccountInvalidated: options.onAccountInvalidated,
    }
    this.vault = new ConnectorSecretVault(options.secretsPath, { masterKey: options.masterKey })
    this.approvals = new AssistantApprovalsStore(options.approvalsDbPath)
    this.store = this.approvals.openAccountStore(options.connectorsDbPath)
    this.driveOptions = { readSessionImage: options.readSessionImage, clippings: options.clippings, readSessionFile: options.readSessionFile, parseDriveDocument: options.parseDriveDocument }
    this.drive = options.driveTransport ?? new WebDavCloudDriveTransport()
    this.emailTransport = options.emailTransport ?? new ImapSmtpEmailTransport({ allowTestHosts: this.allowTestHosts })
    this.onApprovalCreated = options.onApprovalCreated
    this.onApprovalResolved = options.onApprovalResolved
    this.onApprovalsSuperseded = options.onApprovalsSuperseded
    this.onApprovalsExpired = options.onApprovalsExpired
    this.onError = options.onError
  }

  hasUncertainAction(taskId: string): boolean {
    return this.approvals.hasUncertainAction(taskId)
  }

  private taskActionNo(taskId: string): number {
    return this.options.taskActionNo?.(taskId) ?? 1
  }

  private assertProposal(input: TaskProposal, account?: EmailAccountView): void {
    const { taskId, taskAttempt, signal } = input
    if (signal?.aborted) throw new AssistantConnectorError('任务已经停止，无法创建确认卡。', 'task_cancelled')
    if (account && !this.isCurrent(account)) throw new AssistantConnectorError('邮箱身份发生变化，请重新发起。')
    if (taskId == null) return
    if (taskAttempt == null || !Number.isSafeInteger(taskAttempt) || taskAttempt < 1 || !taskId.trim()) {
      throw new AssistantConnectorError('缺少有效的任务轮次。', 'task_stale')
    }
    if (this.approvals.blocksTaskAction(taskId, this.taskActionNo(taskId))) {
      throw new AssistantConnectorError('本任务已有确认卡或执行记录，不能重复申请。', 'task_approval_limit')
    }
    if (!this.options.canAcceptTaskApproval?.(taskId, taskAttempt)) {
      throw new AssistantConnectorError('任务已结束或方向已变，不能创建确认卡。', 'task_stale')
    }
  }

  private isCurrent(account: EmailAccountView, authCode?: string): boolean {
    const latest = this.store.getEmailAccount(account.id, this.hasSecret)
    return latest?.accountEpoch === account.accountEpoch && latest.accountIdentityHash === account.accountIdentityHash
      && identityHash(latest) === account.accountIdentityHash
      && (authCode === undefined || this.vault.get(emailSecretRef(latest)) === authCode)
  }

  private verifyTicket(ticket: ApprovalTicketView): void {
    if (ticket.kind === 'local_action') return
    if (ticket.kind === 'external_write') {
      const remote = this.approvals.getRawPayload(ticket.id)?.remote
      if (remote) {
        if (remote.kind === 'mcp') this.ownerOnly()
        if (digestOf({ sessionId: ticket.sessionId, remote }) !== ticket.argsDigest) throw new AssistantConnectorError('确认内容已变更。')
        return
      }
      this.checkDriveIdentity({ id: ticket.accountId!, accountEpoch: ticket.accountEpoch!, accountIdentityHash: ticket.accountIdentityHash! })
      return
    }
    const account = ticket.accountId && this.store.getEmailAccount(ticket.accountId, this.hasSecret)
    const payload = ticket.emailSend ?? ticket.emailBatchTrash
    if (!account || payload?.accountId !== account.id || account.accountEpoch !== ticket.accountEpoch
      || account.accountIdentityHash !== ticket.accountIdentityHash || identityHash(account) !== ticket.accountIdentityHash) {
      throw new AssistantConnectorError('邮箱身份已变更或无法确认，本次操作已取消。', 'identity_changed')
    }
  }

  private resolveApprovalTtlMs(taskId?: string | null): number {
    return typeof taskId === 'string' && taskId.trim().length > 0
      ? this.taskApprovalTtlMs
      : this.approvalTtlMs
  }

  startMailPolling(): void {
    const ms = this.mailOptions.mailPollIntervalMs ?? 30 * 60_000
    if (this.mailTimer || !Number.isFinite(ms) || ms < 1 || !this.emailTransport.checkInbox) return
    this.mailStop = new AbortController()
    this.mailTimer = setInterval(() => void this.checkNewMail(), ms)
    this.mailTimer.unref()
    void this.checkNewMail()
  }

  stopMailPolling(): void {
    clearInterval(this.mailTimer)
    this.mailTimer = undefined
    this.mailStop.abort()
    this.pendingBaselines.clear()
  }

  // 新卡保存后立即建基线，避免把下一次定时巡检前收到的新信当作旧信。
  requestSkillBaselines(): void {
    if (!this.mailTimer) return
    for (const account of this.listEmailAccounts()) {
      if (account.status === 'connected' && this.mailOptions.hasActiveMailSkills?.(account.id)
        && !this.mailOptions.getSkillMailCursor?.(account)) this.requestBaseline(account.id)
    }
  }

  private requestBaseline(id: string): void {
    if (!this.mailTimer) return
    this.pendingBaselines.add(id)
    if (!this.mailRun) void this.checkNewMail(true)
  }

  checkNewMail(baselineOnly = false): Promise<void> {
    if (this.mailRun) return this.mailRun
    const signal = this.mailStop.signal
    this.mailRun = Promise.resolve().then(async () => {
      try {
        do {
          if (signal.aborted) return
          const pending = new Set(this.pendingBaselines)
          this.pendingBaselines.clear()
          const accounts = this.listEmailAccounts().filter(a => !baselineOnly || pending.has(a.id))
          await this.pollMail(accounts, signal, baselineOnly)
          baselineOnly = true
        } while (this.pendingBaselines.size)
      } catch {
        if (!signal.aborted) this.onError?.(new Error('本次新邮件提醒未完成。'))
      } finally {
        // 必须与最后一次队列检查同步释放，否则此时绑定的账户会错过基线。
        this.mailRun = undefined
      }
    })
    return this.mailRun
  }

  private async pollMail(accounts: EmailAccountView[], signal: AbortSignal, baselineOnly: boolean): Promise<void> {
    const { mailClassifier, mailClassifierTimeoutMs, prepareMailNotice, hasActiveMailSkills, getSkillMailCursor, onMailPolled } = this.mailOptions
    if ((!prepareMailNotice && !onMailPolled) || !this.emailTransport.checkInbox || signal.aborted) return
    const habit = this.store.getHabit('mail-steward')
    const batches: Array<{
      account: EmailAccountView; current: () => boolean; revision: number
      uid: number; validity: string; lines: Map<number, string>
    }> = []
    for (const account of accounts) {
      if (signal.aborted) return
      const cursor = prepareMailNotice && this.store.mailCursor(account)
      const active = !!onMailPolled && hasActiveMailSkills?.(account.id) === true
      const skillCursor = active ? getSkillMailCursor?.(account) : null
      if ((!cursor || (baselineOnly && cursor.uid !== null)) && (!active || (baselineOnly && skillCursor))) continue
      const previous = cursor && cursor.uid !== null && cursor.validity ? { uid: cursor.uid, validity: cursor.validity } : null
      // 两个消费者各自判断是否首次启用。一次拉取从较早的有效位置开始。
      const since = !previous || (skillCursor && skillCursor.uid < previous.uid) ? skillCursor ?? null : previous
      let creds
      try { creds = this.resolveConnectedEmail(account.id) } catch { continue }
      const valid = () => !signal.aborted && this.isCurrent(account, creds.authCode)
        && this.store.getEmailAccount(account.id, this.hasSecret)?.status === 'connected'
      const current = () => valid() && !!cursor && this.store.mailCursor(account)?.revision === cursor.revision
      let head
      try {
        head = await this.emailTransport.checkInbox(creds, since, mail => active || mailRule(mail, habit) === 'unknown',
          AbortSignal.any([signal, AbortSignal.timeout(45_000)]))
      } catch (error) {
        if (valid()) this.noteAuthFailure(account, creds.authCode, error)
        continue
      }
      if (!valid() || !head.validity || !Number.isSafeInteger(head.uid) || head.uid < 0) continue
      let handled: Set<number> | undefined
      // 两条游标代际不一致时，传输层可能只返回了最新水位。不能越过另一条仍有效的游标。
      const emptyReset = since && since.validity !== head.validity
      if (active && hasActiveMailSkills?.(account.id) && !(emptyReset && skillCursor?.validity === head.validity)) {
        try {
          handled = (await onMailPolled({ account, head, signal,
            baselineOnly: baselineOnly || !skillCursor || skillCursor.validity !== head.validity })).handledUids
        } catch {
          if (!signal.aborted) this.onError?.(new Error('邮件流程卡未能完成，本邮箱下次重试。'))
          continue
        }
      }
      if (!cursor || !current() || (baselineOnly && previous) || (emptyReset && previous?.validity === head.validity)) continue
      if (!previous || previous.validity !== head.validity) {
        this.store.advanceMail(account, cursor.revision, head.validity, head.uid)
        continue
      }
      if (head.uid <= previous.uid) continue
      const lines = new Map<number, string>()
      const seen = new Set<number>()
      for (const mail of head.messages) {
        if (!current()) break
        if (!Number.isSafeInteger(mail.uid) || mail.uid <= previous.uid || mail.uid > head.uid || seen.has(mail.uid) || handled?.has(mail.uid)) continue
        seen.add(mail.uid)
        const line = await mailLine(mail, habit, mailClassifier, mailClassifierTimeoutMs ?? 8000, signal)
        if (line) lines.set(mail.uid, line)
      }
      if (current()) batches.push({ account, current, revision: cursor.revision, uid: head.uid, validity: head.validity, lines })
    }
    if (signal.aborted || !batches.length) return
    const delivery = batches.some(batch => batch.lines.size) ? await prepareMailNotice!() : undefined
    if (signal.aborted) return
    // 先等会话就绪，再在同一同步事务内复查开关、认领编号、写卡。写卡失败回滚，推送失败不重发卡片。
    const digest = this.approvals.transaction(() => {
      const keys: string[] = []
      const texts: string[] = []
      for (const { account, current, revision, uid, validity, lines } of batches) {
        if (!current() || !this.store.advanceMail(account, revision, validity, uid)) continue
        for (const [id, text] of lines) {
          if (!this.store.claimMail(account, validity, id)) continue
          keys.push(`${account.id}:${account.accountEpoch}:${validity}:${id}`)
          texts.push(text)
        }
      }
      if (!texts.length || !delivery) return
      const title = `收到 ${texts.length} 封新邮件`
      const notice = { eventKey: `mail:${digestOf(keys.sort())}`, title,
        text: [`**${title}**`, ...texts].join('\n'), pushBody: '已整理到主对话，点开查看发件人和摘要。' }
      delivery.append(notice)
      return notice
    })
    if (digest) await delivery!.notify(digest)
  }

  startExpirySweep(): void {
    if (this.expiryTimer !== undefined || this.expirySweepIntervalMs <= 0) return
    this.expiryTimer = setInterval(() => {
      void this.sweepExpiredApprovals()
    }, this.expirySweepIntervalMs)
    this.expiryTimer.unref?.()
  }

  stopExpirySweep(): void {
    if (this.expiryTimer === undefined) return
    clearInterval(this.expiryTimer)
    this.expiryTimer = undefined
  }

  async sweepExpiredApprovals(): Promise<ApprovalTicketView[]> {
    const expired = this.approvals.expirePendingTickets(this.nowFn())
    if (expired.length > 0) {
      await this.safeNotifyApprovalsExpired(expired)
    }
    return expired
  }

  private hasSecret = (ref: string): boolean => this.vault.has(ref)

  bootstrap(): ConnectorsBootstrapResponse {
    const now = this.nowFn()
    return {
      available: true,
      vaultMode: this.vault.mode,
      now,
      driveAccounts: this.listDriveAccounts(),
      emailAccounts: this.store.listEmailAccounts(this.hasSecret),
      extensions: this.extensions(),
      habits: this.store.listHabits(),
      pendingApprovals: this.approvals.pending(now),
      recentApprovals: this.approvals.recent(now),
    }
  }

  listDriveAccounts(): CloudDriveAccountView[] {
    return this.store.listDriveAccounts()
  }

  private prepareDrive(input: UpsertCloudDriveAccountInput) {
    const email = input.email.trim().toLowerCase()
    const appPassword = input.appPassword?.trim()
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(email) || !appPassword) throw new AssistantConnectorError('请填写坚果云邮箱和应用密码。')
    let defaultFolder: string
    try { defaultFolder = normalizeDrivePath(input.defaultFolder ?? JIANGUOYUN_WEBDAV_PRESET.defaultFolder) }
    catch { throw new AssistantConnectorError('默认目录无效，请检查目录名称和分隔符。') }
    if (!isInsideDriveSafeFolder(defaultFolder + '/test', defaultFolder)) throw new AssistantConnectorError('请选择根目录和回收站以外的专用目录。')
    return { email, appPassword, defaultFolder }
  }

  upsertDriveAccount(input: UpsertCloudDriveAccountInput): CloudDriveAccountView {
    const { email, appPassword, defaultFolder } = this.prepareDrive(input)
    const { account, invalidated } = this.approvals.transaction(() => {
      const old = this.listDriveAccounts()[0]
      if (input.id !== old?.id) throw new AssistantConnectorError('网盘连接已变化，请刷新设置。')
      const account: CloudDriveAccountView = {
        id: old?.id ?? 'drive_' + randomUUID(), email, defaultFolder,
        accountIdentityHash: digestOf({ email, defaultFolder }), accountEpoch: (old?.accountEpoch ?? 0) + 1,
        status: 'connected', lastErrorFriendly: null, lastErrorTech: null,
      }
      const invalidated = old ? this.approvals.supersedeByAccount(old.id, this.nowFn()) : []
      this.store.saveDrive(account)
      this.vault.set(driveRef(account), appPassword)
      return { account, invalidated }
    })
    this.notifyInvalidated(invalidated)
    if (account.accountEpoch > 1) this.vault.delete(driveRef({ ...account, accountEpoch: account.accountEpoch - 1 }))
    return account
  }

  removeDriveAccount(id: string): { ok: true } {
    const invalidated = this.approvals.transaction(() => {
      const account = this.listDriveAccounts().find(a => a.id === id)
      if (!account) return []
      this.store.deleteDrive(id)
      this.vault.delete(driveRef(account))
      return this.approvals.supersedeByAccount(id, this.nowFn())
    })
    this.notifyInvalidated(invalidated)
    return { ok: true }
  }

  private driveCredentials(a: CloudDriveAccountView): DriveCredentials {
    const appPassword = this.vault.get(driveRef(a))
    if (!appPassword) throw new AssistantConnectorError('请重新连接坚果云。')
    return { email: a.email, appPassword }
  }

  private connectedDrive() {
    const account = this.listDriveAccounts()[0]
    if (account?.status !== 'connected') throw new AssistantConnectorError('请到设置中重新连接坚果云。')
    return { account, c: this.driveCredentials(account) }
  }

  private checkDriveIdentity(a: Pick<CloudDriveAccountView, 'id' | 'accountIdentityHash' | 'accountEpoch'>) {
    const latest = this.listDriveAccounts()[0]
    if (!latest || latest.id !== a.id || latest.accountEpoch !== a.accountEpoch || latest.accountIdentityHash !== a.accountIdentityHash ||
        latest.accountIdentityHash !== digestOf({ email: latest.email, defaultFolder: latest.defaultFolder })) {
      throw new AssistantConnectorError('网盘已变更，请重新发起。', 'identity_changed')
    }
    return latest
  }

  private driveError(account: CloudDriveAccountView | undefined, error: unknown, testing = false) {
    const auth = isDriveAuthFailure(error)
    if (error instanceof AssistantConnectorError && !auth) return error
    const status = driveStatus(error)
    const message = auth ? '坚果云应用密码失效，请重新连接。'
      : status === 403 ? '坚果云拒绝访问，请检查顶层同步文件夹和写入权限，或稍后再试。'
      : status === 409 ? '目录不存在或有同名文件，请检查上级文件夹和目标名称。'
      : status === 429 ? '坚果云访问过于频繁，请稍后再试。'
      : status === 404 ? '坚果云找不到文件或目录，请核对路径。'
      : '坚果云暂时无法完成操作，请核对路径和连接。'
    const latest = account && this.listDriveAccounts().find(d => d.id === account.id && d.accountEpoch === account.accountEpoch)
    if (latest && (testing || auth || latest.status === 'connected')) {
      this.store.saveDrive({ ...latest, status: auth ? 'auth_expired' : testing ? 'error' : latest.status,
        lastErrorFriendly: message, lastErrorTech: status ? 'HTTP ' + status : auth ? 'EAUTH' : 'DRIVE_ERROR' })
    }
    return new AssistantConnectorError(message, auth ? 'auth_expired' : 'drive_error')
  }

  async testDriveAccount(input: { id?: string; draft?: UpsertCloudDriveAccountInput }): Promise<CloudDriveTestResult> {
    const account = input.draft ? undefined : this.listDriveAccounts().find(a => a.id === input.id)
    try {
      const draft = input.draft && this.prepareDrive(input.draft)
      const c = draft ?? (account && this.driveCredentials(account))
      if (!c || (await this.drive.statFile(c, '/'))?.type !== 'directory') throw new Error()
      const folder = draft?.defaultFolder ?? account!.defaultFolder
      const topFolder = '/' + folder.split('/')[1]
      const rootDirs = (await this.drive.listDirectory(c, '/').catch(() => []))
        .filter(item => item.type === 'directory').map(item => normalizeDrivePath(item.path))
      const probe = (path: string, top = false) => this.drive.statFile(c, path).catch(error => {
        const status = driveStatus(error)
        if (status === 404 || status === 409 || (top && status === 403)) return null
        throw error
      })
      const listed = rootDirs.includes(topFolder)
      const top = listed ? undefined : await probe(topFolder, true)
      if (top === null && rootDirs.length > 0) {
        return { ok: false, message: '坚果云账号已连通，但顶层目录「' + topFolder + '」尚未在坚果云中创建，请先在网页端创建同步文件夹，建议改为 /我的坚果云/晓灵。' }
      }
      const actual = folder === topFolder ? top : await probe(folder, true)
      if (top?.type === 'file' || actual?.type === 'file') {
        return { ok: false, message: '坚果云账号已连通，但默认目录是一个文件，请改用文件夹。' }
      }
      if (account) {
        this.checkDriveIdentity(account)
        this.store.saveDrive({ ...account, status: 'connected', lastErrorFriendly: null, lastErrorTech: null })
      }
      if (actual?.type === 'directory' || (folder === topFolder && listed)) {
        return { ok: true, directoryState: 'exists', message: '坚果云连接成功，默认目录存在，尚未验证写入权限。' }
      }
      if (listed || top?.type === 'directory') {
        return { ok: true, directoryState: 'parent_exists', message: '已确认顶层同步目录，未找到默认子目录，尚未验证写入权限。' }
      }
      return { ok: true, directoryState: 'unverified', message: '坚果云账号已连通，未能验证默认目录是否存在或可写。' }
    } catch (error) {
      return { ok: false, message: this.driveError(account, error, true).message }
    }
  }

  async listDriveDirectory(input: { path?: string; guard?: TurnApprovalGuardState }) {
    if (input.guard) input.guard.taintedByExternalPrivateRead = input.guard.taintedByPrivateRead = input.guard.taintedByExternalRead = true
    const { account, c } = this.connectedDrive()
    const path = normalizeDrivePath(input.path ?? '/')
    try {
      const entries = await this.drive.listDirectory(c, path)
      this.checkDriveIdentity(account)
      return entries.slice(0, 100)
    } catch (error) { throw this.driveError(account, error) }
  }

  async readDriveFile(input: { path: string; guard: TurnApprovalGuardState }): Promise<CloudDriveReadResult> {
    input.guard.taintedByExternalPrivateRead = input.guard.taintedByPrivateRead = input.guard.taintedByExternalRead = true
    const { account, c } = this.connectedDrive()
    const path = normalizeDrivePath(input.path)
    const entry = await this.drive.statFile(c, path).catch(error => { throw this.driveError(account, error) })
    checkDriveFile(path, entry)
    const bytes = await this.drive.downloadFile(c, path).catch(error => { throw this.driveError(account, error) })
    if (bytes.length > MAX_DRIVE_BYTES) throw new AssistantConnectorError('文件超过 20MB。')
    let text: string
    try {
      if (!this.driveOptions.parseDriveDocument) throw new Error()
      text = await this.driveOptions.parseDriveDocument(path.split('/').at(-1)!, bytes)
    } catch {
      if (!/\.(txt|md|csv|json)$/iu.test(path) || bytes.includes(0)) throw new AssistantConnectorError('无法安全解析此文档。')
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    }
    this.checkDriveIdentity(account)
    return { path, byteSize: bytes.length, text: wrapExternalUntrustedData('坚果云', text.length > 60000 ? text.slice(0, 60000) + '\n（内容已截断）' : text) }
  }

  private async driveContent(sessionId: string, content?: string, sessionFileId?: string) {
    if (typeof content === 'string' && sessionFileId === undefined) return Buffer.from(content)
    if (sessionFileId && content === undefined) {
      const bytes = await this.driveOptions.readSessionFile?.(sessionId, sessionFileId)
      if (bytes) return Buffer.from(bytes)
    }
    throw new AssistantConnectorError('请只提供文本或本次对话生成的文件。')
  }

  // 目录仅用于确定性避重，文件名不进入模型上下文。审批草稿随票落库，重启后仍可建索引。
  async saveClipping(input: DriveWrite & { clipping: ClippingInput; image?: SessionImage }) {
    if (containsSensitiveSecret(input.clipping)) throw new AssistantConnectorError('含敏感凭证，不能归档。')
    if (input.clipping.imageDrivePath !== undefined) throw new AssistantConnectorError('原图路径只能由系统生成。')
    const image = input.image
    if (image && (input.clipping.kind !== 'photo_archive' || !image.attachmentId || !image.bytes.length ||
        image.bytes.length > MAX_DRIVE_BYTES || !PHOTO_EXTENSIONS.includes(image.ext) ||
        image.mediaType !== 'image/' + (image.ext === 'jpg' ? 'jpeg' : image.ext) ||
        createHash('sha256').update(image.bytes).digest('hex') !== image.sha256)) {
      throw new AssistantConnectorError('原图格式、大小或校验值异常。')
    }
    this.assertProposal(input)
    if (!this.driveOptions.clippings) throw new AssistantConnectorError('剪藏索引不可用。')
    const { account, c } = this.connectedDrive()
    const dir = parentPath(buildClippingDrivePath({ ...input.clipping, baseFolder: account.defaultFolder }))
    const entries = await this.drive.listDirectory(c, dir).catch(error => {
      if (driveStatus(error) === 404 || driveStatus(error) === 409) return []
      throw this.driveError(account, error)
    })
    this.checkDriveIdentity(account)
    const existingNames = entries.map(entry => entry.name)
    const targetPath = buildClippingDrivePath({ ...input.clipping, baseFolder: account.defaultFolder, existingNames })
    return this.planDriveWrite({ ...input, existingNames, targetPath }, 'save')
  }

  private indexClipping(clipping: ClippingInput, drivePath: string): boolean {
    try {
      if (!this.driveOptions.clippings) return false
      this.driveOptions.clippings.saveRecord({ ...clipping, drivePath })
      return true
    } catch { return false } // 网盘已写成功，不能让用户误重试上传。
  }

  async executeOrProposeDriveSave(input: DriveWrite & { targetPath: string; content?: string; sessionFileId?: string }) {
    return this.planDriveWrite(input, 'save')
  }

  async executeOrProposeDriveMove(input: DriveWrite & { sourcePath: string; targetPath: string }) {
    return this.planDriveWrite(input, 'move')
  }

  async executeOrProposeDriveTrash(input: DriveWrite & { sourcePath: string; permanent?: boolean }) {
    if (input.permanent) throw new AssistantConnectorError('禁止永久删除。', 'permanent_delete_blocked')
    return this.planDriveWrite(input, 'trash')
  }

  // 首次剪藏尚无月目录时，对子文件的探测也可能返回父目录冲突。
  // 实写仍逐层验证目录、拒绝覆盖，审批前后都核对目标版本。
  private async probeWriteTarget(c: DriveCredentials, path: string) {
    try { return await this.drive.statFile(c, path) }
    catch (error) {
      if (driveStatus(error) === 404 || driveStatus(error) === 409) return null
      throw error
    }
  }

  private async planDriveWrite(input: DriveWrite & {
    clipping?: ClippingInput; image?: SessionImage; existingNames?: string[]; targetPath?: string; sourcePath?: string; content?: string; sessionFileId?: string
  }, action: 'save' | 'move' | 'trash') {
    this.assertProposal(input)
    const { account, c } = this.connectedDrive()
    const now = this.nowFn()
    const trashDir = resolveDriveTrashDir(account.defaultFolder)
    const trashPath = (path: string) => trashDir + '/' + now + '-' + path.split('/').at(-1)
    const source = action === 'save' ? undefined : normalizeDrivePath(input.sourcePath!)
    const raw = action === 'trash' ? trashPath(source!) : input.targetPath
    if (!raw || raw.endsWith('/')) throw new AssistantConnectorError('请指定文件名。')
    let target = normalizeDrivePath(raw.startsWith('/') ? raw : account.defaultFolder + '/' + raw)
    if (source === '/' || source === target || target === DRIVE_TRASH || target === trashDir) throw new AssistantConnectorError('请核对文件路径。')
    const stat = (path: string) => this.probeWriteTarget(c, path).catch(error => { throw this.driveError(account, error) })
    const image = input.image
    let clipping = input.clipping
    let imagePath: string | undefined
    // 列目录最多返回 100 项，截断时还要探测同基名的其他图片后缀。
    if (clipping) {
      const names = new Set(input.existingNames)
      for (let attempt = 0; ; attempt++) {
        if (attempt > 8) throw new AssistantConnectorError('同名文件较多，请换个主题摘要。')
        if (image) {
          const pair = buildPhotoArchivePairPaths({ ...clipping, baseFolder: account.defaultFolder, imageExt: image.ext, existingNames: names })
          target = pair.mdPath
          imagePath = pair.imagePath
        } else target = buildClippingDrivePath({ ...clipping, baseFolder: account.defaultFolder, existingNames: names })
        let taken = !!await stat(target) || !!(imagePath && await stat(imagePath))
        if (!taken && imagePath && (input.existingNames?.length ?? 0) >= 100) {
          for (const ext of PHOTO_EXTENSIONS) {
            const other = target.slice(0, -3) + '.' + ext
            if (other !== imagePath && await stat(other)) { taken = true; break }
          }
        }
        if (!taken) break
        names.add(target)
      }
      if (imagePath) clipping = { ...clipping, imageDrivePath: imagePath }
    }
    const content = clipping ? renderClippingMarkdown(clipping) : input.content
    const data = action === 'save' ? await this.driveContent(input.sessionId, content, input.sessionFileId) : undefined
    if (data && data.length > MAX_DRIVE_BYTES) throw new AssistantConnectorError('文件超过 20MB。')
    // 先验证会话文件归属，非法引用不应占用本轮唯一的自动写入机会。
    const firstWrite = !input.guard.writeRequested
    input.guard.writeRequested = true
    const original = source ? await stat(source) : null
    let existing = clipping ? null : await stat(target)
    if ((source && original?.type !== 'file') || existing?.type === 'directory' || (action === 'trash' && existing)) {
      throw new AssistantConnectorError('源文件不存在、路径为目录或回收站重名，请核对后重试。')
    }
    this.checkDriveIdentity(account)
    this.assertProposal(input)
    const direct = firstWrite && action === 'save' && !existing && !input.batch && isInsideDriveSafeFolder(target, account.defaultFolder)
    const scheduled = !!input.taskId || input.isScheduledRun !== false
    const decision = evaluateConnectorAction({
      category: direct ? 'single_write' : 'batch_write', isScheduledRun: scheduled,
      explicitUserIntent: input.explicitUserIntent === true && input.guard.autoWriteCount === 0, guard: input.guard,
    })
    if (decision.action === 'deny') throw new AssistantConnectorError(decision.reason, decision.code)
    if (decision.action === 'allow' && data) {
      let imageSaved = false
      try {
        await this.drive.ensureDirectory(c, parentPath(target))
        this.checkDriveIdentity(account)
        this.assertProposal(input)
        if (!isTurnTainted(input.guard)) {
          if (image && imagePath) {
            await this.drive.putFile(c, imagePath, image.bytes)
            imageSaved = true
            this.checkDriveIdentity(account)
            this.assertProposal(input)
            if (isTurnTainted(input.guard)) throw new AssistantConnectorError('本轮已读取外部资料。')
          }
          await this.drive.putFile(c, target, data)
          return { executed: true as const, targetPath: target, imageDrivePath: imagePath,
            indexFailed: clipping && !this.indexClipping(clipping, target) }
        }
      } catch (error) {
        if (imageSaved && imagePath) throw new AssistantConnectorError(this.partialArchive(account, imagePath, error))
        if (driveStatus(error) === 412) {
          if (input.clipping) throw new AssistantConnectorError('刚出现同名文件，未覆盖，请重新剪藏。')
          existing = await stat(target)
          if (existing?.type !== 'file') throw new AssistantConnectorError('目标已变化，请核对后重试。')
        } else if (!driveStatus(error) && !isDriveAuthFailure(error) && !(error instanceof AssistantConnectorError)) throw new AssistantConnectorError('未收到完整回执，请先到坚果云核对，不要重复写入。')
        else throw this.driveError(account, error)
      }
    }
    let contentPreview = imagePath ? ('文字档案：' + target + '\n原图：' + imagePath + '\n\n' + content).slice(0, 4000)
      : content?.slice(0, 4000)
    if (data && input.sessionFileId) {
      try {
        contentPreview = (await this.driveOptions.parseDriveDocument?.(target.split('/').at(-1)!, data))?.slice(0, 4000)
      } catch { /* 无法预览时仍允许主人核对已生成的文件卡。 */ }
      contentPreview ||= '请在对话中打开原文件，核对内容后再批准。'
    }
    const preview: ExternalWritePreview = {
      accountLabel: account.email, action: existing && action === 'save' ? 'overwrite' : action,
      targetPath: target, ...(source ? { sourcePath: source } : {}),
      ...(existing ? { willOverwrite: true, backupPath: trashPath(target) } : {}),
      ...(data ? { byteSize: data.length + (image?.bytes.length ?? 0), contentPreview, sessionFileId: input.sessionFileId } : {}),
      reasonCode: existing ? 'overwrite_approval' : !firstWrite ? 'multi_write_limit_approval'
        : decision.action === 'allow' ? 'tainted_turn_write_approval' : decision.code,
    }
    const draft = {
      ...(clipping ? { clipping } : {}),
      ...(image && imagePath ? { imageAttachment: {
        attachmentId: image.attachmentId, ext: image.ext, sha256: image.sha256, imagePath, bytes: image.bytes.length,
      } } : {}),
      content: data ? content : undefined, hash: data && createHash('sha256').update(data).digest('hex'),
      sourceStat: original ? driveStat(original) : undefined, targetStat: existing ? driveStat(existing) : undefined,
      sourceVersion: original ? digestOf(original) : undefined, targetVersion: existing ? digestOf(existing) : undefined,
    }
    const createdAt = this.nowFn()
    const ticket = this.approvals.insertTicket({
      id: 'apr_' + randomUUID().slice(0, 10), kind: 'external_write',
      title: '坚果云 · ' + ({ save: '新建文件', overwrite: '覆盖文件', move: '移动或改名', trash: '移入回收站' })[preview.action],
      summary: imagePath ? target + '\n原图：' + imagePath : target,
      sessionId: input.sessionId, taskId: input.taskId ?? null, taskAttempt: input.taskAttempt,
      actionNo: input.taskId ? this.taskActionNo(input.taskId) : null, account, createdAt,
      expiresAt: createdAt + (scheduled ? this.taskApprovalTtlMs : this.approvalTtlMs),
      argsDigest: digestOf({ preview, draft }), payload: { externalWrite: preview, driveDraft: draft },
    }, () => { this.checkDriveIdentity(account); this.assertProposal(input) })
    await this.safeNotifyApprovalCreated(ticket)
    return { executed: false as const, ticket }
  }

  private partialArchive(account: CloudDriveAccountView | undefined, path: string, error: unknown) {
    const reason = driveStatus(error) === 412 ? '同名文件已存在，未覆盖。' : this.driveError(account, error).message
    return '原图已存至 ' + path + '，文字档案未确认写入：' + reason + '请先核对，勿重复上传。'
  }

  private async executeDriveTicket(ticket: ApprovalTicketView, payload?: StoredApprovalPayload) {
    const p = payload?.externalWrite
    const draft = payload?.driveDraft
    let account: CloudDriveAccountView | undefined
    let attempted = false
    let backedUp = false
    let verifyingMove = false
    let moving = false
    let savedImagePath: string | undefined
    try {
      if (!p || !draft || digestOf({ preview: p, draft }) !== ticket.argsDigest) throw new AssistantConnectorError('确认内容不完整，请重新发起。')
      const connected = this.connectedDrive()
      account = connected.account
      this.verifyTicket(ticket)
      const { c } = connected
      const data = p.sourcePath ? undefined : await this.driveContent(ticket.sessionId, draft.content, p.sessionFileId)
      if (data && createHash('sha256').update(data).digest('hex') !== draft.hash) throw new AssistantConnectorError('待上传文件已变化，请重新确认。')
      const ref = draft.imageAttachment
      let image: SessionImage | undefined
      if (ref) {
        image = await this.driveOptions.readSessionImage?.(ticket.sessionId, ref.attachmentId)
        if (!image || image.attachmentId !== ref.attachmentId || image.ext !== ref.ext ||
            image.bytes.length !== ref.bytes || image.sha256 !== ref.sha256 ||
            createHash('sha256').update(image.bytes).digest('hex') !== ref.sha256 ||
            draft.clipping?.imageDrivePath !== ref.imagePath || ref.imagePath !== p.targetPath.slice(0, -3) + '.' + ref.ext) {
          throw new AssistantConnectorError('原图不可用或已变化，请重新确认。')
        }
        if (await this.probeWriteTarget(c, ref.imagePath)) throw new AssistantConnectorError('原图目标已存在，未覆盖。')
      }
      const target = await this.probeWriteTarget(c, p.targetPath)
      const source = p.sourcePath ? await this.probeWriteTarget(c, p.sourcePath) : null
      if (draft.clipping && (target || p.action !== 'save' || p.backupPath || !data)) {
        throw new AssistantConnectorError('剪藏目标已变化，未覆盖原文件。')
      }
      verifyDriveVersion(target, draft.targetVersion, draft.targetStat)
      verifyDriveVersion(source, draft.sourceVersion, draft.sourceStat)
      if (!!target !== !!p.backupPath || !!source !== !!p.sourcePath) throw new AssistantConnectorError(changedDriveFile)

      const move = async (from: string, to: string, digest?: string, approved?: DriveFileStat) => {
        const current = await this.probeWriteTarget(c, from)
        verifyDriveVersion(current, digest, approved)
        if (!current || current.type !== 'file') throw new AssistantConnectorError(changedDriveFile)
        const { etag, modified, size } = approved ?? current
        this.checkDriveIdentity(connected.account)
        attempted = moving = true
        await this.drive.moveFile(c, from, to, { expectedEtag: etag, expectedModified: modified, expectedSize: size })
        if (!etag || etag.startsWith('W/')) {
          verifyingMove = true
          const moved = await this.drive.statFile(c, to)
          if (moved?.type !== 'file' || moved.size !== size || (etag && moved.etag !== etag) ||
              (modified && moved.modified !== modified)) throw new AssistantConnectorError('移后核对发现差异。')
          verifyingMove = false
        }
        moving = false
      }
      this.checkDriveIdentity(account)
      await this.drive.ensureDirectory(c, parentPath(p.targetPath))
      if (p.backupPath) {
        await this.drive.ensureDirectory(c, parentPath(p.backupPath))
        if (p.sourcePath) verifyDriveVersion(await this.probeWriteTarget(c, p.sourcePath), draft.sourceVersion, draft.sourceStat)
        await move(p.targetPath, p.backupPath, draft.targetVersion, draft.targetStat)
        backedUp = true
      }
      if (p.sourcePath) {
        verifyDriveVersion(await this.probeWriteTarget(c, p.targetPath))
        await move(p.sourcePath, p.targetPath, draft.sourceVersion, draft.sourceStat)
      } else if (data) {
        this.checkDriveIdentity(account)
        attempted = true
        if (ref && image) {
          await this.drive.putFile(c, ref.imagePath, image.bytes)
          savedImagePath = ref.imagePath
          this.checkDriveIdentity(account)
        }
        await this.drive.putFile(c, p.targetPath, data)
      }
      const indexFailed = draft.clipping && !this.indexClipping(draft.clipping, p.targetPath)
      return this.approvals.recordExecutionOutcome(ticket.id, {
        executionState: 'succeeded', resultSummary: indexFailed ? '已存至坚果云，本地索引未建成，请勿重复上传。' : backedUp ? '已备份原文件并完成操作。' : '网盘操作已完成。',
      })!
    } catch (error) {
      const status = driveStatus(error)
      const changed = !verifyingMove && (status === 412 || (error instanceof AssistantConnectorError && error.message === changedDriveFile))
      const unknown = verifyingMove || (!changed && backedUp) || (attempted && !changed && (!status || status >= 500 || status === 408))
      const friendly = savedImagePath ? new AssistantConnectorError(this.partialArchive(account, savedImagePath, error))
        : changed ? new AssistantConnectorError(changedDriveFile + (backedUp ? '原目标已备份，请核对回收站。' : ''))
        : this.driveError(account, error)
      return this.approvals.recordExecutionOutcome(ticket.id, {
        executionState: unknown ? 'unknown' : 'failed',
        resultSummary: unknown && moving ? '移后核对发现差异或回执不明，请前往坚果云确认。'
          : unknown && !savedImagePath ? (backedUp ? '原文件已备份，请核对回收站和目标路径。' : '执行结果未知，请到坚果云核对。') : friendly.message,
        errorFriendly: unknown ? null : friendly.message,
      })!
    }
  }

  private prepareAccount(input: UpsertEmailAccountInput) {
    const email = input.email.trim().toLowerCase()
    if (!/^[^@\s|]+@[^@\s|]+$/u.test(email)) throw new AssistantConnectorError('请填写正确的邮箱地址', 'invalid_email')
    const preset = findEmailPreset(input.provider)
    if (preset.id !== input.provider) throw new AssistantConnectorError('不支持该邮箱类型。')
    if (input.id !== undefined && !/^[a-zA-Z0-9_-]+$/u.test(input.id)) throw new AssistantConnectorError('邮箱编号无效。')
    const existing = input.id ? this.store.getEmailAccount(input.id, this.hasSecret) : undefined
    const id = existing?.id ?? input.id ?? `mail_${randomUUID().slice(0, 8)}`
    const endpoints = {
      provider: preset.id, email,
      imapHost: validateExternalHost(input.imapHost ?? preset.imapHost, { allowTestHosts: this.allowTestHosts }),
      imapPort: input.imapPort ?? preset.imapPort,
      imapSecure: input.imapSecure ?? preset.imapSecure,
      smtpHost: validateExternalHost(input.smtpHost ?? preset.smtpHost, { allowTestHosts: this.allowTestHosts }),
      smtpPort: input.smtpPort ?? preset.smtpPort,
      smtpSecure: input.smtpSecure ?? preset.smtpSecure,
    }
    for (const port of [endpoints.imapPort, endpoints.smtpPort]) {
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new AssistantConnectorError('服务器端口须为 1 到 65535 的整数。')
    }
    if (typeof endpoints.imapSecure !== 'boolean' || typeof endpoints.smtpSecure !== 'boolean') throw new AssistantConnectorError('连接安全设置无效。')
    const hash = identityHash(endpoints)
    const changed = existing !== undefined && (existing.accountIdentityHash !== hash || identityHash(existing) !== hash
      || existing.imapSecure !== endpoints.imapSecure || existing.smtpSecure !== endpoints.smtpSecure)
    const code = input.authCode?.trim()
    if (changed && (!code || code === this.vault.get(emailSecretRef(existing)))) throw new AssistantConnectorError('邮箱或服务器已变更，请提供新授权码。', 'identity_changed')
    const authCode = code || (existing && this.vault.get(emailSecretRef(existing)))
    if (!authCode) throw new AssistantConnectorError('请填写邮箱授权码（不是登录密码）', 'missing_auth_code')
    const now = this.nowFn()
    const account: Omit<EmailAccountView, 'hasAuthCode'> = {
      ...endpoints, id, accountIdentityHash: hash, accountEpoch: existing ? existing.accountEpoch + Number(changed) : randomInt(1, 2 ** 47),
      displayName: input.displayName?.trim() || preset.label, status: 'connected',
      lastSyncAt: changed || code ? null : existing?.lastSyncAt ?? null, lastErrorFriendly: null, lastErrorTech: null,
      trashFolder: changed ? null : existing?.trashFolder ?? null, sentFolder: changed ? null : existing?.sentFolder ?? null,
      createdAt: existing?.createdAt ?? now, updatedAt: now,
    }
    return { account, authCode, existing, changed }
  }

  upsertEmailAccount(input: UpsertEmailAccountInput): EmailAccountView {
    const { saved, invalidated, oldRef } = this.approvals.transaction(() => {
      const { account, existing, changed, authCode } = this.prepareAccount(input)
      const invalidated = changed ? this.approvals.supersedeByAccount(account.id, this.nowFn()) : []
      // 新身份使用独立密钥引用，跨文件写入中断也不能把新凭证交给旧主机。
      if (input.authCode?.trim()) this.vault.set(emailSecretRef(account), authCode)
      const saved = this.store.upsertEmailAccount(account, this.hasSecret)
      return { saved, invalidated, oldRef: changed && existing ? emailSecretRef(existing) : null }
    })
    this.notifyInvalidated(invalidated)
    if (oldRef) this.vault.delete(oldRef)
    if (saved.newMailEnabled && this.store.mailCursor(saved)?.uid === null) this.requestBaseline(saved.id)
    return saved
  }

  setNewMailEnabled(id: string, enabled: boolean): EmailAccountView {
    if (typeof enabled !== 'boolean') throw new AssistantConnectorError('请重新选择是否提醒。')
    const saved = this.approvals.transaction(() => {
      this.store.setNewMailEnabled(id, enabled)
      const account = this.store.getEmailAccount(id, this.hasSecret)
      if (!account) throw new AssistantConnectorError('邮箱已断开，请刷新后重试。')
      return account
    })
    if (enabled && this.store.mailCursor(saved)?.uid === null) this.requestBaseline(id)
    return saved
  }

  async testEmailAccount(input: { id?: string; draft?: UpsertEmailAccountInput }): Promise<EmailTestResult> {
    const now = this.nowFn()
    if (input.draft !== undefined) {
      try {
        const { account, authCode } = this.prepareAccount(input.draft)
        return await this.emailTransport.testConnection({ account, authCode })
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : '请检查邮箱设置。' }
      }
    }
    const id = input.id?.trim() ?? ''
    const account = this.store.getEmailAccount(id, this.hasSecret)
    if (account === undefined) {
      return { ok: false, message: '找不到这个邮箱账号，请刷新页面后重试。' }
    }
    const authCode = this.vault.get(emailSecretRef(account))
    if (!authCode) {
      this.store.updateEmailStatus(account.id, { status: 'auth_expired', lastErrorFriendly: '授权码已缺失，请重新填写授权码。' }, now)
      return { ok: false, message: '授权码已缺失，请重新填写授权码。' }
    }
    const result = await this.emailTransport.testConnection({ account, authCode })
    if (!this.isCurrent(account, authCode)) return { ok: false, message: '邮箱设置已变更，请重新测试。' }
    if (result.ok) {
      this.store.updateEmailStatus(account.id, {
        status: 'connected',
        lastSyncAt: now,
        lastErrorFriendly: null,
        lastErrorTech: null,
        trashFolder: result.trashFolder ?? account.trashFolder,
        sentFolder: result.sentFolder ?? account.sentFolder,
      }, now)
      if (this.store.mailCursor(account)?.uid === null) this.requestBaseline(account.id)
    } else if (result.tech?.includes('AUTH_FAILED') || isAuthFailureError(result.tech ?? result.message)) {
      this.store.updateEmailStatus(account.id, {
        status: 'auth_expired',
        lastErrorFriendly: result.message,
        lastErrorTech: result.tech,
      }, now)
    } else {
      this.store.updateEmailStatus(account.id, {
        status: 'error',
        lastErrorFriendly: result.message,
        lastErrorTech: result.tech ?? null,
      }, now)
    }
    return result
  }

  removeEmailAccount(id: string): { ok: true } {
    const invalidated = this.approvals.transaction(() => {
      const account = this.store.getEmailAccount(id, this.hasSecret)
      const tickets = this.approvals.supersedeByAccount(id, this.nowFn())
      this.store.deleteEmailAccount(id)
      if (account) this.vault.delete(emailSecretRef(account))
      return tickets
    })
    this.notifyInvalidated(invalidated)
    return { ok: true }
  }

  saveHabit(skillId: string, rules: string): { ok: true; skillId: string; rules: string } {
    const cleanId = skillId.trim() || 'mail-steward'
    const cleanRules = rules.trim().slice(0, 1200)
    this.store.saveHabit(cleanId, cleanRules, this.nowFn())
    return { ok: true, skillId: cleanId, rules: cleanRules }
  }

  getBootstrap() { return this.bootstrap() }

  private ownerOnly() {
    if (this.friendMode) throw new AssistantConnectorError('仅主人可以使用远程服务。')
  }

  private extensions() {
    return this.friendMode ? [] : this.store.listExtensions(this.hasSecret)
  }

  listMcpTools() {
    return this.extensions().filter(ext => ext.enabled && ext.status === 'connected')
      .flatMap(ext => (ext.tools ?? []).map(tool => ({ ...tool, extensionId: ext.id, extensionName: ext.name, revision: ext.updatedAt })))
  }

  private endpoint(input: ExtensionInput) {
    this.ownerOnly()
    const url = externalUrl(input.url, this.allowPrivateBaseUrl)
    if (url.search || (input.transport && input.transport !== 'streamable-http')) throw new AssistantConnectorError('请使用远程 HTTPS 地址，令牌请填入独立授权栏。')
    const prev = this.extensions().find(ext => ext.id === input.id)
    if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new AssistantConnectorError('启用状态不正确。')
    const secret = input.secret?.trim() || (prev?.url === url.href ? this.vault.get('ext:' + prev.id) : undefined)
    if (secret && (this.vault.mode !== 'encrypted' || !/^[a-zA-Z0-9._~+\/-]+=*$/u.test(secret))) throw new AssistantConnectorError('请检查加密凭证箱及授权设置。')
    return { url: url.href, secret, allowPrivateBaseUrl: this.allowPrivateBaseUrl }
  }

  async testExtension(input: { id?: string; draft?: ExtensionInput }) {
    this.ownerOnly()
    const draft = input.draft ?? this.extensions().find(ext => ext.id === input.id)
    if (!draft || draft.enabled === false) throw new AssistantConnectorError('请先启用远程服务。')
    const { tools } = await remoteMcp(this.endpoint(draft))
    return { ok: true as const, tools }
  }

  async upsertExtension(input: ExtensionInput): Promise<ExternalExtensionView> {
    const endpoint = this.endpoint(input)
    const id = input.id ?? randomUUID()
    if (!/^[a-z0-9_-]{1,64}$/iu.test(id) || !input.name.trim()) throw new AssistantConnectorError('服务编号或名称不正确。')
    if (endpoint.secret && [input.name, input.description, input.presetId, endpoint.url, id].some(v => v?.includes(endpoint.secret!))) {
      throw new AssistantConnectorError('请勿将令牌写入公开字段。')
    }
    const prev = this.extensions().find(ext => ext.id === id)
    const enabled = input.enabled ?? prev?.enabled ?? true
    if (typeof enabled !== 'boolean') throw new AssistantConnectorError('启用状态不正确。')
    let tools: RemoteTool[] = []
    let error: string | null = null
    if (enabled) {
      try { tools = (await remoteMcp(endpoint)).tools }
      catch { error = '连接未成功，请检查服务地址与授权。' }
    }
    if (prev?.updatedAt !== this.extensions().find(ext => ext.id === id)?.updatedAt) throw new AssistantConnectorError('配置已变更，请刷新。')
    if (endpoint.secret) this.vault.set('ext:' + id, endpoint.secret)
    else this.vault.delete('ext:' + id)
    return this.store.upsertExtension({
      id, name: input.name.trim(), url: endpoint.url, presetId: input.presetId ?? 'custom',
      description: input.description ?? '', enabled, transport: 'streamable-http', tools,
      status: enabled ? error ? 'error' : 'connected' : 'disabled', lastErrorFriendly: error,
      updatedAt: Math.max(this.nowFn(), (prev?.updatedAt ?? 0) + 1),
    }, this.hasSecret)
  }

  removeExtension(id: string): { ok: true } {
    this.ownerOnly()
    this.vault.delete('ext:' + id)
    this.store.deleteExtension(id)
    return { ok: true }
  }

  async callExtension(input: { id: string; name: string; args: Record<string, unknown>; sessionId: string; markTurnTainted: () => void; revision?: number }) {
    this.ownerOnly()
    const ext = this.extensions().find(e => e.id === input.id && e.enabled && e.status === 'connected')
    const tool = ext?.tools?.find(t => t.name === input.name)
    if (!ext || !tool || (input.revision !== undefined && input.revision !== ext.updatedAt)) throw new AssistantConnectorError('远程工具不可用。')
    const plan = { kind: 'mcp' as const, id: ext.id, name: tool.name, args: input.args, revision: ext.updatedAt, url: ext.url }
    if (tool.readOnly) {
      const result = await remoteMcp(this.endpoint(ext), { ...plan, approved: false, markTurnTainted: input.markTurnTainted })
      return { text: result.text! }
    }
    const ticket = await this.proposeRemote(input.sessionId, '调用远程工具 ' + tool.name,
      ext.name + ' · ' + ext.url + '\n' + JSON.stringify(input.args), plan)
    return { ticket }
  }

  async proposeRemote(sessionId: string, title: string, summary: string, remote: NonNullable<StoredApprovalPayload['remote']>) {
    if (remote.kind === 'mcp') this.ownerOnly()
    const createdAt = this.nowFn()
    const ticket = this.approvals.insertTicket({
      id: 'apr_' + randomUUID(), kind: 'external_write', account: null, sessionId, title, summary,
      createdAt, expiresAt: createdAt + this.approvalTtlMs, argsDigest: digestOf({ sessionId, remote }), payload: { remote },
    }, () => {})
    await this.safeNotifyApprovalCreated(ticket)
    return ticket
  }

  private async executeRemote(ticket: ApprovalTicketView, plan: NonNullable<StoredApprovalPayload['remote']>) {
    try {
      if (plan.kind === 'calendar') {
        if (!this.executeCalendar) throw new Error()
        const resultSummary = await this.executeCalendar(plan.data, ticket.sessionId)
        return this.approvals.recordExecutionOutcome(ticket.id, { executionState: 'succeeded', resultSummary })!
      }
      this.ownerOnly()
      const ext = this.extensions().find(e => e.id === plan.id && e.enabled && e.status === 'connected'
        && e.updatedAt === plan.revision && e.url === plan.url)
      if (!ext) throw new Error()
      const result = await remoteMcp(this.endpoint(ext), {
        ...plan, approved: true, markTurnTainted: () => this.markTurnTainted?.(ticket.sessionId),
      })
      return this.approvals.recordExecutionOutcome(ticket.id, {
        executionState: result.failed ? 'failed' : 'succeeded', resultSummary: result.text ?? null,
      })!
    } catch {
      return this.approvals.recordExecutionOutcome(ticket.id, { executionState: 'unknown', resultSummary: '无法确认远程执行结果，请核对后再操作。' })!
    }
  }
  buildL1Directory(): string {
    return buildConnectedSkillsL1Directory({
      driveAccounts: this.listDriveAccounts(),
      emailAccounts: this.store.listEmailAccounts(this.hasSecret),
      extensions: this.extensions(),
    })
  }

  loadSkill(skillId: string): string {
    const rules = this.store.getHabit(skillId)
    return loadSkillDocument(skillId, rules)
  }

  listEmailAccounts(): EmailAccountView[] {
    return this.store.listEmailAccounts(this.hasSecret)
  }

  private resolveConnectedEmail(accountId?: string): { account: EmailAccountView; authCode: string } {
    const accounts = this.store.listEmailAccounts(this.hasSecret)
    if (!accounts.length) {
      throw new AssistantConnectorError('还没有连接任何邮箱，请先去「设置 → 我的邮箱」添加。', 'no_account')
    }
    const key = accountId?.trim()
    const connected = accounts.filter(a => a.status === 'connected')
    const matches = key
      ? accounts.filter(a => a.id === key || a.email.toLowerCase() === key.toLowerCase())
      : connected.length ? connected : accounts
    if (!matches.length) {
      throw new AssistantConnectorError('找不到指定的邮箱，请调用 mail_list_accounts 获取真实 accountId。', 'account_not_found')
    }
    if (matches.length !== 1) {
      throw new AssistantConnectorError('有多个可能的邮箱，请调用 mail_list_accounts 并明确指定 accountId。', 'account_ambiguous')
    }
    const [target] = matches
    if (target.status === 'auth_expired') {
      throw new AssistantConnectorError(`${target.displayName}授权码已失效，请去「设置 → 我的邮箱」重新填写授权码。`, 'auth_expired')
    }
    if (target.status !== 'connected') {
      throw new AssistantConnectorError('该邮箱连接异常或已停用，请到「设置 → 我的邮箱」检查连接。', 'connection_error')
    }
    const authCode = this.vault.get(emailSecretRef(target))
    if (!authCode) {
      this.store.updateEmailStatus(target.id, { status: 'auth_expired', lastErrorFriendly: '授权码已缺失，请重新填写授权码。' }, this.nowFn())
      throw new AssistantConnectorError(`${target.displayName}授权码缺失，请重新填写。`, 'auth_expired')
    }
    return { account: target, authCode }
  }

  private noteAuthFailure(account: EmailAccountView, authCode: string, error: unknown): void {
    if (!isAuthFailureError(error) || !this.isCurrent(account, authCode)) return
    this.store.updateEmailStatus(account.id, {
      status: 'auth_expired', lastErrorFriendly: '授权码已失效，请重新填写授权码。', lastErrorTech: 'AUTH_FAILED',
    }, this.nowFn())
  }

  private mailReadError(account: EmailAccountView, authCode: string, error: unknown): never {
    if (error instanceof AssistantConnectorError) throw error
    if (isAuthFailureError(error)) {
      this.noteAuthFailure(account, authCode, error)
      throw new AssistantConnectorError('邮箱授权码已失效，请去「设置 → 我的邮箱」重新填写。', 'auth_expired')
    }
    throw new AssistantConnectorError('读取邮箱失败，请检查邮箱连接及邮件或文件夹是否存在。', 'connection_error')
  }

  async searchEmails(input: { accountId?: string } & import('./email-client.ts').EmailSearchInput) {
    const { account, authCode } = this.resolveConnectedEmail(input.accountId)
    try {
      const messages = await this.emailTransport.searchMessages({ account, authCode }, input)
      if (!this.isCurrent(account, authCode)) throw new AssistantConnectorError('邮箱已变更，请重新查询。')
      return { accountId: account.id, account, messages, scannedCount: messages.scannedCount ?? messages.length }
    } catch (error) {
      this.mailReadError(account, authCode, error)
    }
  }

  async readEmail(input: { accountId?: string; uid: string; folder?: string }): Promise<{ accountId: string; account: EmailAccountView; message: EmailMessageDetail }> {
    const { account, authCode } = this.resolveConnectedEmail(input.accountId)
    try {
      const message = await this.emailTransport.readMessage({ account, authCode }, { ...input, ...(this.parseAttachment ? { parseAttachment: this.parseAttachment } : {}) })
      if (!this.isCurrent(account, authCode)) throw new AssistantConnectorError('邮箱已变更，请重新读取。')
      return { accountId: account.id, account, message }
    } catch (error) {
      this.mailReadError(account, authCode, error)
    }
  }

  // 本地票据不绑定邮箱或网盘，按会话和完整计划校验，仍复用任务代际与单次裁决。
  async proposeLocalAction(input: TaskProposal & { sessionId: string; plan: LocalActionApprovalPlan }): Promise<ApprovalTicketView> {
    const { sessionId, plan } = input
    const createdAt = this.nowFn()
    const ticket = this.approvals.insertTicket({
      id: 'apr_' + randomUUID().slice(0, 10), kind: 'local_action', account: null,
      title: plan.title, summary: formatApprovalSummary(plan), sessionId, createdAt,
      taskId: input.taskId, taskAttempt: input.taskAttempt, actionNo: input.taskId ? this.taskActionNo(input.taskId) : null,
      expiresAt: createdAt + this.resolveApprovalTtlMs(input.taskId),
      argsDigest: digestOf({ sessionId, plan }), payload: { localAction: plan },
    }, () => this.assertProposal(input))
    await this.safeNotifyApprovalCreated(ticket)
    return ticket
  }

  // 邮件外发与批量清理始终弹卡。
  async proposeSendEmail(input: TaskProposal & {
    sessionId: string
    accountId?: string
    to: readonly string[]
    subject: string
    bodyText: string
  }): Promise<ApprovalTicketView> {
    this.assertProposal(input)
    const { account } = this.resolveConnectedEmail(input.accountId)
    const recipients = input.to.map(r => r.trim())
    if (!recipients.length || recipients.some(address => !/^[^@\s,;<>]+@[^@\s,;<>]+$/u.test(address))) {
      throw new AssistantConnectorError('请逐一填写有效的收件人邮箱地址。', 'invalid_recipient')
    }
    if (Array.from(input.subject).length > 160) throw new AssistantConnectorError('主题超过 160 字，请精简后再提交。')
    const chars = Array.from(input.bodyText)
    if (chars.length > 8000) throw new AssistantConnectorError('正文超过 8000 字，请精简后再提交。')
    const subject = input.subject.trim()
    const bodyText = input.bodyText
    const bodyPreview = chars.length > 360 ? `${chars.slice(0, 360).join('')}…` : bodyText
    const now = this.nowFn()
    const ticket = this.approvals.insertTicket({
      id: `apr_${randomUUID().slice(0, 10)}`,
      kind: 'email_send',
      title: `发邮件给 ${recipients[0]}`,
      summary: `主题「${subject || '（无主题）'}」`,
      sessionId: input.sessionId,
      taskId: input.taskId ?? null,
      actionNo: input.taskId ? this.taskActionNo(input.taskId) : null,
      taskAttempt: input.taskAttempt,
      account,
      argsDigest: digestOf({ kind: 'email_send', accountIdentityHash: account.accountIdentityHash, to: recipients, subject, bodyText }),
      payload: {
        emailSend: {
          accountId: account.id,
          accountLabel: account.displayName,
          fromAddress: account.email,
          to: recipients,
          subject: subject || '（无主题）',
          bodyPreview,
          bodyText,
        },
      },
      expiresAt: now + this.resolveApprovalTtlMs(input.taskId),
      createdAt: now,
    }, () => this.assertProposal(input, account))
    await this.safeNotifyApprovalCreated(ticket)
    return ticket
  }

  async proposeBatchEmailCleanup(input: CleanupProposal): Promise<ApprovalTicketView | null> {
    if (input.taskId == null) return this.prepareCleanup(input)
    // 运行中插话改向不会递增任务轮次，只中断改向前的扫描，不影响后续新提议。
    const scan = new AbortController()
    this.searches.set(scan, input.taskId)
    try {
      const signal = input.signal ? AbortSignal.any([input.signal, scan.signal]) : scan.signal
      return await this.prepareCleanup({ ...input, signal })
    } finally {
      this.searches.delete(scan)
    }
  }

  private async prepareCleanup(input: CleanupProposal): Promise<ApprovalTicketView | null> {
    this.assertProposal(input)
    const { account, authCode } = this.resolveConnectedEmail(input.accountId)
    const folder = input.folder?.trim() || 'INBOX'
    const limit = Math.min(50, Math.max(1, Math.trunc(input.limit ?? 30)))
    const messages = input.precomputedMessages
      ? input.precomputedMessages.slice(0, limit)
      : (await this.searchEmails({ accountId: account.id, folder, limit })).messages
    this.assertProposal(input, account)

    const buckets = new Map<string, { label: string; items: EmailMessageSummary[] }>()
    for (const msg of messages) {
      const cat = isPromoEmail(msg)
      if (!cat.isPromo) continue
      const existing = buckets.get(cat.groupId) ?? { label: cat.groupLabel, items: [] }
      existing.items.push(msg)
      buckets.set(cat.groupId, existing)
    }
    const groups: CleanupMailGroup[] = [...buckets.entries()].map(([id, value]) => ({
      id,
      label: value.label,
      count: value.items.length,
      items: value.items.map((msg) => ({
        uid: msg.uid,
        subject: msg.subject,
        from: msg.from,
        dateLabel: formatShortDate(msg.dateMs),
      })),
    }))
    const totalCount = groups.reduce((sum, g) => sum + g.count, 0)
    if (totalCount === 0) return null

    let detectedTrash = account.trashFolder
    if (detectedTrash === null && this.emailTransport.detectFolders !== undefined) {
      try {
        const folders = await this.emailTransport.detectFolders({ account, authCode })
        this.assertProposal(input, account)
        if (folders.trashFolder) {
          detectedTrash = folders.trashFolder
          this.store.updateEmailStatus(account.id, {
            status: account.status,
            trashFolder: folders.trashFolder,
            sentFolder: folders.sentFolder ?? account.sentFolder,
          }, this.nowFn())
        }
      } catch (error) {
        this.assertProposal(input, account)
        if (isAuthFailureError(error)) {
          this.mailReadError(account, authCode, error)
        }
        // 探测失败时回落默认目录名
      }
    }
    const trashFolder = detectedTrash ?? 'Deleted Messages'
    const now = this.nowFn()
    const ticket = this.approvals.insertTicket({
      id: `apr_${randomUUID().slice(0, 10)}`,
      kind: 'email_batch_trash',
      title: `批量清理确认 · ${account.displayName}`,
      summary: `已筛选出 ${totalCount} 封推广邮件，确认后仅移入回收站。`,
      sessionId: input.sessionId,
      taskId: input.taskId ?? null,
      actionNo: input.taskId ? this.taskActionNo(input.taskId) : null,
      taskAttempt: input.taskAttempt,
      account,
      argsDigest: digestOf({ kind: 'email_batch_trash', accountIdentityHash: account.accountIdentityHash, folder, trashFolder, groups }),
      payload: {
        emailBatchTrash: {
          accountId: account.id,
          accountLabel: account.displayName,
          sourceFolder: folder,
          trashFolder,
          totalCount,
          groups,
        },
      },
      expiresAt: now + this.resolveApprovalTtlMs(input.taskId),
      createdAt: now,
    }, () => this.assertProposal(input, account))
    await this.safeNotifyApprovalCreated(ticket)
    return ticket
  }

  listApprovals(sessionId?: string): readonly ApprovalTicketView[] {
    return this.approvals.listTickets({ sessionId, now: this.nowFn() })
  }

  listApprovalsByIds(ids: readonly string[]): ApprovalTicketView[] {
    return this.approvals.byIds(ids, this.nowFn())
  }

  async resolveApproval(input: {
    ticketId: string
    decision: 'approve' | 'reject'
    selectedGroupIds?: readonly string[]
    selectedUids?: readonly string[]
    deviceId?: string
  }): Promise<ApprovalTicketView> {
    const now = this.nowFn()
    const deviceId = typeof input.deviceId === 'string' && input.deviceId.trim().length > 0 ? input.deviceId.trim() : null
    if (input.decision !== 'approve' && input.decision !== 'reject') throw new AssistantConnectorError('请选择批准或拒绝。')
    const targetStatus = input.decision === 'approve' ? 'approved' : 'rejected'
    const claimed = this.approvals.claimPending(input.ticketId, targetStatus, deviceId, now, ticket => {
      if (ticket.taskId !== null && (ticket.taskAttempt === null || !this.options.canResolveTaskApproval?.(ticket.taskId, ticket.taskAttempt))) {
        throw new AssistantConnectorError('任务轮次已变更或已取消，无法执行。', 'task_stale')
      }
      if (ticket.taskId && input.decision === 'approve' &&
        this.approvals.blocksTaskAction(ticket.taskId, this.taskActionNo(ticket.taskId), ticket.id)) {
        throw new AssistantConnectorError('同一任务存在其他确认卡或执行记录，请先核对，未重复执行。', 'task_approval_limit')
      }
      this.verifyTicket(ticket)
    }, input)
    if (!claimed.ok) {
      if (claimed.expiredNow && claimed.current) {
        await this.safeNotifyApprovalsExpired([claimed.current])
      }
      if (claimed.current !== undefined) return claimed.current
      throw new AssistantConnectorError(claimed.reason, 'conflict')
    }

    let finalTicket = claimed.ticket
    if (input.decision === 'reject') {
      finalTicket = this.approvals.recordExecutionOutcome(finalTicket.id, {
        executionState: 'idle', resultSummary: finalTicket.kind === 'local_action' ? '已拒绝，未执行本地操作。'
          : finalTicket.kind === 'external_write' ? '已拒绝，未执行外部操作。' : '已暂缓执行，不会改动你的邮箱。',
      }) ?? finalTicket
      await this.safeNotifyApprovalResolved(finalTicket, deviceId)
      return finalTicket
    }

    const payload = this.approvals.getRawPayload(finalTicket.id)
    if (finalTicket.kind === 'local_action') {
      const plan = payload?.localAction
      const sessionId = finalTicket.sessionId
      let result: string | undefined
      try {
        if (plan && digestOf({ sessionId, plan }) === finalTicket.argsDigest) {
          result = await this.executeLocalAction?.(plan, sessionId, finalTicket.taskId)
        }
      } catch { /* 不把异常中的文件路径、参数等转发给微信 */ }
      finalTicket = this.approvals.recordExecutionOutcome(finalTicket.id, result
        ? { executionState: 'succeeded', resultSummary: result }
        : { executionState: 'failed', errorFriendly: '本地操作未成功，请核对参数后重新发起。', resultSummary: '未成功执行。' }) ?? finalTicket
      await this.safeNotifyApprovalResolved(finalTicket, deviceId)
      return finalTicket
    }
    if (finalTicket.kind === 'external_write') {
      finalTicket = payload?.remote ? await this.executeRemote(finalTicket, payload.remote) : await this.executeDriveTicket(finalTicket, payload)
      await this.safeNotifyApprovalResolved(finalTicket, deviceId)
      return finalTicket
    }
    let credentials: ReturnType<AssistantConnectorsService['resolveConnectedEmail']> | undefined
    try {
      credentials = this.resolveConnectedEmail(finalTicket.accountId!)
      const { account, authCode } = credentials
      if (account.accountIdentityHash !== finalTicket.accountIdentityHash || account.accountEpoch !== finalTicket.accountEpoch) {
        throw new AssistantConnectorError('邮箱身份已更改。')
      }
      if (finalTicket.kind === 'email_send' && payload?.emailSend !== undefined) {
        if (typeof payload.emailSend.bodyText !== 'string') throw new AssistantConnectorError('缺少邮件全文，请重新起草。')
        const sent = await this.emailTransport.sendMessage(
          { account, authCode },
          {
            to: payload.emailSend.to,
            subject: payload.emailSend.subject,
            bodyText: payload.emailSend.bodyText,
          },
        )
        if (sent.accepted?.length === 0 || (!sent.accepted && sent.rejected?.length)) throw new Error('未确认任何收件人接收。')
        finalTicket = this.approvals.recordExecutionOutcome(finalTicket.id, {
          executionState: sent.rejected?.length ? 'partial' : 'succeeded',
          resultSummary: sent.rejected?.length
            ? `部分成功。已接受：${sent.accepted?.join('、')}。未接受：${sent.rejected.join('、')}。请勿重复发送。`
            : `已通过 ${account.displayName} 发出，其他设备上的同一条确认通知已自动消掉。`,
        }) ?? finalTicket
      } else if (finalTicket.kind === 'email_batch_trash' && payload?.emailBatchTrash !== undefined) {
        const plan = payload.emailBatchTrash
        const targetUids = plan.selectedUids ?? []
        if (targetUids.length === 0) {
          finalTicket = this.approvals.recordExecutionOutcome(finalTicket.id, {
            executionState: 'succeeded', resultSummary: '未勾选任何邮件，没有做任何清理。',
          }) ?? finalTicket
        } else {
          const moved = await this.emailTransport.moveMessages(
            { account, authCode },
            {
              uids: targetUids,
              sourceFolder: plan.sourceFolder,
              targetFolder: plan.trashFolder,
            },
          )
          if (!moved.movedCount) throw new Error('没有移动任何邮件')
          const partial = moved.partial || moved.movedCount !== targetUids.length
          const hasReliableTargetUids = this.isCurrent(account) && Array.isArray(moved.targetUids) && moved.targetUids.length === moved.movedCount
          finalTicket = this.approvals.recordExecutionOutcome(finalTicket.id, {
            executionState: partial ? 'partial' : 'succeeded',
            resultSummary: partial
              ? `部分成功，已移动 ${moved.movedCount}/${targetUids.length} 封，请核对回收站，不要重复清理。`
              : hasReliableTargetUids
              ? `已将 ${moved.movedCount} 封邮件移入 ${account.displayName} 回收站。`
              : `已将 ${moved.movedCount} 封邮件移入 ${account.displayName} 回收站（该邮箱未返回新编号，如需找回请到回收站手动移回）。`,
            ...(hasReliableTargetUids
              ? {
                  undo: {
                    kind: 'email_batch_trash' as const,
                    accountId: account.id,
                    accountIdentityHash: account.accountIdentityHash,
                    accountEpoch: account.accountEpoch,
                    sourceFolder: plan.sourceFolder,
                    trashFolder: plan.trashFolder,
                    uids: [...moved.targetUids!],
                  },
                }
              : {}),
          }) ?? finalTicket
        }
      } else {
        throw new AssistantConnectorError('审批内容缺失，本次操作已停止。')
      }
    } catch (error) {
      if (credentials) this.noteAuthFailure(credentials.account, credentials.authCode, error)
      const message = error instanceof Error ? error.message : String(error)
      const raw = redactConnectorText(credentials ? message.replaceAll(credentials.authCode, '[已隐藏]') : message)
      finalTicket = this.approvals.recordExecutionOutcome(finalTicket.id, {
        executionState: error instanceof EmailOutcomeUnknownError ? 'unknown' : 'failed',
        resultSummary: error instanceof EmailOutcomeUnknownError ? '未收到完整回执，请核对邮箱，系统不会自动重试。' : '执行时遇到问题，没有完成这次操作。',
        errorFriendly: isAuthFailureError(error)
          ? '邮箱授权码已失效，请去「设置 → 我的邮箱」重新填写后再试。'
          : error instanceof EmailOutcomeUnknownError ? null : '操作暂时没成功，请到邮箱核对。',
        errorTech: raw.slice(0, 240),
      }) ?? finalTicket
    }
    await this.safeNotifyApprovalResolved(finalTicket, deviceId)
    return finalTicket
  }

  async undoApproval(input: { ticketId: string; deviceId?: string }): Promise<ApprovalTicketView> {
    const claimed = this.approvals.claimUndo(input.ticketId, this.nowFn(), (ticket, undo) => {
      this.verifyTicket(ticket)
      if (undo.accountId !== ticket.accountId || undo.accountIdentityHash !== ticket.accountIdentityHash || undo.accountEpoch !== ticket.accountEpoch) {
        throw new AssistantConnectorError('撤销记录与邮箱身份不一致。')
      }
    })
    if (!claimed.ok) throw new AssistantConnectorError(claimed.reason, claimed.code)
    const { undo } = claimed
    let credentials: ReturnType<AssistantConnectorsService['resolveConnectedEmail']> | undefined
    let updated: ApprovalTicketView
    try {
      credentials = this.resolveConnectedEmail(undo.accountId)
      if (credentials.account.accountIdentityHash !== undo.accountIdentityHash || credentials.account.accountEpoch !== undo.accountEpoch) {
        throw new AssistantConnectorError('撤销时邮箱身份已更改。')
      }
      const moved = await this.emailTransport.moveMessages(credentials, {
        uids: undo.uids, sourceFolder: undo.trashFolder, targetFolder: undo.sourceFolder,
      })
      const partial = moved.partial || moved.movedCount !== undo.uids.length
      updated = this.approvals.finishUndo(input.ticketId, partial ? 'failed' : 'succeeded', partial
        ? `撤销未全部完成，仅放回 ${moved.movedCount}/${undo.uids.length} 封，请核对邮箱。`
        : `已撤销：${moved.movedCount} 封邮件已放回原文件夹。`, this.nowFn())
    } catch (error) {
      if (credentials) this.noteAuthFailure(credentials.account, credentials.authCode, error)
      const unknown = error instanceof EmailOutcomeUnknownError
      const failed = this.approvals.finishUndo(input.ticketId, unknown ? 'unknown' : 'failed', unknown
        ? '撤销结果未知，请到邮箱核对。' : isAuthFailureError(error)
        ? '撤销失败，授权码已失效，请重新连接邮箱。' : '撤销未成功，请在邮箱中核对。', this.nowFn())
      await this.notifyUndone(failed, input.deviceId ?? null)
      if (unknown) return failed
      throw new AssistantConnectorError(failed.resultSummary!)
    }
    await this.notifyUndone(updated, input.deviceId ?? null)
    return updated
  }

  recoverInFlightApprovals(): void {
    this.approvals.recoverInFlightApprovals()
    const retired = this.approvals.retireProvenDuplicates(this.nowFn())
    if (retired.length) this.notifySuperseded(retired)
    // 新卡落库后、任务暂停前崩溃：恢复同一轮的等待。旧卡若无法证明已执行，保留现场供核对。
    for (const ticket of this.approvals.pendingTaskTickets(this.nowFn())) {
      if (ticket.taskId && ticket.taskAttempt !== null) this.options.restoreTaskApproval?.(ticket.taskId, ticket.taskAttempt, ticket.title)
    }
  }

  async reconcileApproval(input: { ticketId: string; outcome: 'succeeded' | 'failed'; deviceId?: string }): Promise<ApprovalTicketView> {
    const ticket = this.approvals.reconcile(input.ticketId, input.outcome, this.nowFn())
    if (!ticket) throw new AssistantConnectorError('该确认卡不在待核对状态，请刷新。')
    if (ticket.undoState !== 'none') await this.notifyUndone(ticket, input.deviceId ?? null)
    else await this.safeNotifyApprovalResolved(ticket, input.deviceId ?? null)
    return ticket
  }

  async reconcileWaitingApprovalTasks(tasks: readonly { id: string; attempt: number }[], handlers: {
    finish: (id: string, note: string) => Promise<unknown>
    needsReview: (id: string) => void
  }): Promise<void> {
    for (const task of tasks) {
      const ticket = this.approvals.taskTicket(task.id, task.attempt, this.nowFn(), task.attempt === 1, this.options.taskActionNo?.(task.id))
      if (ticket?.status === 'pending') continue
      if (this.options.canResolveTaskApproval && !this.options.canResolveTaskApproval(task.id, task.attempt)) continue
      if (this.approvals.hasUncertainAction(task.id)) {
        handlers.needsReview(task.id)
        continue
      }
      if (!ticket || ticket.status === 'superseded') {
        if (ticket?.status === 'superseded') this.notifySuperseded([ticket.id])
        await handlers.finish(task.id, ticket?.resultSummary ?? '原确认卡已失效或找不到，本轮已结束，请核对后再发起。')
        if (ticket) this.approvals.markTaskResumed(ticket.id, this.nowFn())
      } else if (ticket.status === 'expired') {
        await this.safeNotifyApprovalsExpired([ticket])
      } else {
        await this.safeNotifyApprovalResolved(ticket, ticket.resolvedByDeviceId)
      }
    }
  }

  private async notifyUndone(ticket: ApprovalTicketView, deviceId: string | null): Promise<void> {
    try { await this.options.onApprovalUndone?.(ticket, deviceId) } catch (error) { this.onError?.(error) }
  }

  private notifyInvalidated(tickets: ApprovalTicketView[]): void {
    if (!tickets.length) return
    this.notifySuperseded(tickets.map(t => t.id))
    for (const ticket of tickets) {
      if (ticket.taskId && this.options.onAccountInvalidated) {
        this.trackCallback(async () => {
          await this.options.onAccountInvalidated?.(ticket)
          this.approvals.markTaskResumed(ticket.id, this.nowFn())
        })
      }
    }
  }

  private notifySuperseded(ids: string[]): void {
    this.trackCallback(async () => { await this.onApprovalsSuperseded?.(ids) })
  }

  private trackCallback(work: () => Promise<void>): void {
    const pending = work().catch(error => { this.onError?.(error) })
    this.pendingCallbacks.add(pending)
    void pending.finally(() => this.pendingCallbacks.delete(pending))
  }

  async drainCallbacks(): Promise<void> {
    await this.mailRun
    await Promise.all(this.pendingCallbacks)
  }

  supersedeTaskApprovals(taskId: string): string[] {
    for (const [scan, id] of this.searches) if (id === taskId) scan.abort()
    const ids = this.approvals.supersedeByTask(taskId, this.nowFn())
    if (ids.length) this.notifySuperseded(ids)
    return ids
  }

  private async safeNotifyApprovalCreated(ticket: ApprovalTicketView): Promise<void> {
    try {
      await this.onApprovalCreated?.(ticket)
    } catch (error) {
      this.onError?.(error)
    }
  }

  private async safeNotifyApprovalResolved(ticket: ApprovalTicketView, deviceId: string | null): Promise<void> {
    try {
      await this.onApprovalResolved?.(ticket, deviceId)
      if (ticket.taskId && this.onApprovalResolved && ticket.executionState !== 'unknown') this.approvals.markTaskResumed(ticket.id, this.nowFn())
    } catch (error) {
      this.onError?.(error)
    }
  }

  private async safeNotifyApprovalsExpired(tickets: readonly ApprovalTicketView[]): Promise<void> {
    try {
      await this.onApprovalsExpired?.(tickets)
      if (this.onApprovalsExpired) {
        for (const ticket of tickets) if (ticket.taskId) this.approvals.markTaskResumed(ticket.id, this.nowFn())
      }
    } catch (error) {
      this.onError?.(error)
    }
  }

  close(): void {
    for (const scan of this.searches.keys()) scan.abort()
    this.stopMailPolling()
    this.stopExpirySweep()
    this.store.close()
    this.approvals.close()
  }
}
