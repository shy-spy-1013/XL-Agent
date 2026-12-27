import type { ClippingInput, PhotoExtension } from '@personal/assistant-clippings/contract'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  CloudDriveAccountView, ExternalWritePreview,
  ApprovalActionKind, LocalActionApprovalPlan,
  ApprovalTicketStatus,
  ApprovalTicketView,
  ConnectorAccountStatus,
  EmailAccountView,
  EmailBatchTrashPreview,
  EmailProviderPresetId,
  EmailSendPreview,
  ExternalExtensionView,
} from './contract.ts'

/**
 * 两个独立 `0600` SQLite 小库（绝不改 `engine.db` schema v33）：
 * - `assistant-connectors.db`：邮箱连接元数据（不含授权码明文）、扩展元数据、个人习惯；
 * - `assistant-approvals.db`：审批账本（原子单次消费 + 保存审批草稿与回执，不存明文密钥）。
 */

function openSecureDb(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    const parent = dirname(dbPath)
    if (!existsSync(parent)) mkdirSync(parent, { recursive: true, mode: 0o700 })
  }
  const db = new DatabaseSync(dbPath)
  if (dbPath !== ':memory:') {
    try {
      chmodSync(dbPath, 0o600)
    } catch {
      // ignore on non-POSIX
    }
  }
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;')
  return db
}

export function identityHash(account: Pick<EmailAccountView, 'provider' | 'email' | 'imapHost' | 'imapPort' | 'smtpHost' | 'smtpPort'>): string {
  return createHash('sha256').update([account.provider, account.email, account.imapHost, account.imapPort,
    account.smtpHost, account.smtpPort].join('|')).digest('hex')
}

export function emailSecretRef(account: Pick<EmailAccountView, 'id' | 'accountEpoch' | 'accountIdentityHash'>): string {
  return account.accountEpoch === 0 ? `email:${account.id}` : `email:${account.id}:${account.accountEpoch}:${account.accountIdentityHash}`
}

function atomic<T>(db: DatabaseSync, run: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = run()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

interface RawEmailRow {
  new_mail_enabled: number
  account_identity_hash: string
  account_epoch: number
  id: string
  provider: string
  display_name: string
  email: string
  imap_host: string
  imap_port: number
  imap_secure: number
  smtp_host: string
  smtp_port: number
  smtp_secure: number
  status: string
  last_sync_at: number | null
  last_error_friendly: string | null
  last_error_tech: string | null
  trash_folder: string | null
  sent_folder: string | null
  created_at: number
  updated_at: number
}

interface RawExtRow {
  tools_json: string
  id: string
  preset_id: string
  name: string
  description: string
  url: string
  enabled: number
  status: string
  last_error_friendly: string | null
  updated_at: number
}

interface RawApprovalRow {
  account_identity_hash: string | null
  account_id: string | null
  account_epoch: number | null
  task_attempt: number | null
  task_resumed_at: number | null
  execution_state: ApprovalTicketView['executionState']
  undo_state: ApprovalTicketView['undoState']
  reconcile_note: string | null
  id: string
  kind: string
  status: string
  title: string
  summary: string
  session_id: string
  task_id: string | null
  args_digest: string
  payload_json: string
  undo_json: string | null
  undone_at: number | null
  result_summary: string | null
  error_friendly: string | null
  error_tech: string | null
  resolved_by_device_id: string | null
  expires_at: number
  resolved_at: number | null
  created_at: number
}

function parseJson<T>(raw: string | null | undefined): T | undefined {
  if (typeof raw !== 'string' || raw.length === 0) return undefined
  try {
    return JSON.parse(raw) as T
  } catch {
    return undefined
  }
}

export class AssistantConnectorsStore {
  private readonly db: DatabaseSync
  private closed = false

  private readonly shared: boolean

  constructor(dbPath: string, sharedDb?: DatabaseSync) {
    this.shared = sharedDb !== undefined
    this.db = sharedDb ?? openSecureDb(dbPath)
    // 与审批库共用连接，换号与作废票据使用同一个 BEGIN IMMEDIATE。
    const schema = this.shared ? 'accounts' : 'main'
    if (this.shared) {
      if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 })
      this.db.prepare('ATTACH DATABASE ? AS accounts').run(dbPath)
      if (dbPath !== ':memory:') chmodSync(dbPath, 0o600)
      this.db.exec('PRAGMA accounts.journal_mode = WAL')
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ${schema}.drive_accounts (
        id TEXT PRIMARY KEY, email TEXT NOT NULL, account_identity_hash TEXT NOT NULL,
        account_epoch INTEGER NOT NULL, default_folder TEXT NOT NULL, status TEXT NOT NULL,
        last_error_friendly TEXT, last_error_tech TEXT
      );
      CREATE TABLE IF NOT EXISTS ${schema}.email_accounts (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        display_name TEXT NOT NULL,
        email TEXT NOT NULL,
        imap_host TEXT NOT NULL,
        imap_port INTEGER NOT NULL,
        imap_secure INTEGER NOT NULL DEFAULT 1,
        smtp_host TEXT NOT NULL,
        smtp_port INTEGER NOT NULL,
        smtp_secure INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'connected',
        last_sync_at INTEGER,
        last_error_friendly TEXT,
        last_error_tech TEXT,
        trash_folder TEXT,
        sent_folder TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS ${schema}.mail_notified (
        account_id TEXT NOT NULL, epoch INTEGER NOT NULL, validity TEXT NOT NULL,
        uid INTEGER NOT NULL, PRIMARY KEY(account_id, epoch, validity, uid)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS ${schema}.external_extensions (
        id TEXT PRIMARY KEY,
        preset_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'connected',
        last_error_friendly TEXT,
        updated_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS ${schema}.skill_habits (
        skill_id TEXT PRIMARY KEY,
        rules_text TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
    `)
    atomic(this.db, () => {
      if (!this.db.prepare(`PRAGMA ${schema}.table_info(external_extensions)`).all().some(c => c.name === 'tools_json')) {
        this.db.exec(`ALTER TABLE ${schema}.external_extensions ADD COLUMN tools_json TEXT NOT NULL DEFAULT '[]'`)
      }
      const columns = this.db.prepare(`PRAGMA ${schema}.table_info(email_accounts)`).all().map(c => c.name)
      for (const [name, definition] of Object.entries({
        new_mail_enabled: 'INTEGER NOT NULL DEFAULT 1', mail_revision: 'INTEGER NOT NULL DEFAULT 0',
        mail_validity: 'TEXT', mail_uid: 'INTEGER',
      })) {
        if (!columns.includes(name)) this.db.exec(`ALTER TABLE email_accounts ADD COLUMN ${name} ${definition}`)
      }
      if (!columns.includes('account_epoch')) this.db.exec('ALTER TABLE email_accounts ADD COLUMN account_epoch INTEGER NOT NULL DEFAULT 0')
      if (!columns.includes('account_identity_hash')) this.db.exec('ALTER TABLE email_accounts ADD COLUMN account_identity_hash TEXT')
      const rows = this.db.prepare('SELECT * FROM email_accounts WHERE account_identity_hash IS NULL').all() as unknown as RawEmailRow[]
      for (const row of rows) {
        const hash = identityHash(this.toEmailView(row, () => false))
        this.db.prepare('UPDATE email_accounts SET account_identity_hash = ? WHERE id = ?').run(hash, row.id)
      }
    })
  }

  listDriveAccounts(): CloudDriveAccountView[] {
    if (this.closed) return []
    return this.db.prepare(`SELECT id, email, account_identity_hash AS accountIdentityHash,
      account_epoch AS accountEpoch, default_folder AS defaultFolder, status,
      last_error_friendly AS lastErrorFriendly, last_error_tech AS lastErrorTech FROM drive_accounts`).all() as unknown as CloudDriveAccountView[]
  }

  saveDrive(a: CloudDriveAccountView): void {
    this.db.prepare(`INSERT OR REPLACE INTO drive_accounts
      (id,email,account_identity_hash,account_epoch,default_folder,status,last_error_friendly,last_error_tech)
      VALUES (?,?,?,?,?,?,?,?)`).run(a.id,a.email,a.accountIdentityHash,a.accountEpoch,a.defaultFolder,a.status,a.lastErrorFriendly,a.lastErrorTech)
  }

  deleteDrive(id: string): void {
    this.db.prepare('DELETE FROM drive_accounts WHERE id=?').run(id)
  }

  private toEmailView(row: RawEmailRow, hasSecret: (ref: string) => boolean): EmailAccountView {
    const status = (
      row.status === 'connected' || row.status === 'auth_expired' || row.status === 'error' || row.status === 'disabled'
        ? row.status
        : 'error'
    ) satisfies ConnectorAccountStatus
    return {
      id: row.id,
      newMailEnabled: row.new_mail_enabled !== 0,
      accountIdentityHash: row.account_identity_hash,
      accountEpoch: row.account_epoch,
      provider: row.provider as EmailProviderPresetId,
      displayName: row.display_name,
      email: row.email,
      imapHost: row.imap_host,
      imapPort: row.imap_port,
      imapSecure: row.imap_secure === 1,
      smtpHost: row.smtp_host,
      smtpPort: row.smtp_port,
      smtpSecure: row.smtp_secure === 1,
      status,
      lastSyncAt: row.last_sync_at,
      lastErrorFriendly: row.last_error_friendly,
      lastErrorTech: row.last_error_tech,
      trashFolder: row.trash_folder,
      sentFolder: row.sent_folder,
      hasAuthCode: hasSecret(emailSecretRef({ id: row.id, accountEpoch: row.account_epoch, accountIdentityHash: row.account_identity_hash })),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }

  listEmailAccounts(hasSecret: (ref: string) => boolean): EmailAccountView[] {
    if (this.closed) return []
    const rows = this.db.prepare('SELECT * FROM email_accounts ORDER BY created_at ASC').all() as unknown as RawEmailRow[]
    return rows.map((row) => this.toEmailView(row, hasSecret))
  }

  getEmailAccount(id: string, hasSecret: (ref: string) => boolean): EmailAccountView | undefined {
    if (this.closed) return undefined
    const row = this.db.prepare('SELECT * FROM email_accounts WHERE id = ?').get(id) as RawEmailRow | undefined
    return row === undefined ? undefined : this.toEmailView(row, hasSecret)
  }

  upsertEmailAccount(
    account: Omit<EmailAccountView, 'hasAuthCode'>,
    hasSecret: (ref: string) => boolean,
  ): EmailAccountView {
    this.db.prepare(`
      INSERT INTO email_accounts (
        id, account_identity_hash, account_epoch, provider, display_name, email,
        imap_host, imap_port, imap_secure,
        smtp_host, smtp_port, smtp_secure,
        status, last_sync_at, last_error_friendly, last_error_tech,
        trash_folder, sent_folder, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        account_identity_hash = excluded.account_identity_hash,
        mail_uid = CASE WHEN account_epoch = excluded.account_epoch THEN mail_uid END,
        mail_validity = CASE WHEN account_epoch = excluded.account_epoch THEN mail_validity END,
        new_mail_enabled = CASE WHEN account_epoch = excluded.account_epoch THEN new_mail_enabled ELSE 1 END,
        account_epoch = excluded.account_epoch,
        provider = excluded.provider,
        display_name = excluded.display_name,
        email = excluded.email,
        imap_host = excluded.imap_host,
        imap_port = excluded.imap_port,
        imap_secure = excluded.imap_secure,
        smtp_host = excluded.smtp_host,
        smtp_port = excluded.smtp_port,
        smtp_secure = excluded.smtp_secure,
        status = excluded.status,
        last_sync_at = excluded.last_sync_at,
        last_error_friendly = excluded.last_error_friendly,
        last_error_tech = excluded.last_error_tech,
        trash_folder = excluded.trash_folder,
        sent_folder = excluded.sent_folder,
        updated_at = excluded.updated_at
    `).run(
      account.id,
      account.accountIdentityHash,
      account.accountEpoch,
      account.provider,
      account.displayName,
      account.email,
      account.imapHost,
      account.imapPort,
      account.imapSecure ? 1 : 0,
      account.smtpHost,
      account.smtpPort,
      account.smtpSecure ? 1 : 0,
      account.status,
      account.lastSyncAt,
      account.lastErrorFriendly,
      account.lastErrorTech,
      account.trashFolder,
      account.sentFolder,
      account.createdAt,
      account.updatedAt,
    )
    return this.getEmailAccount(account.id, hasSecret)!
  }

  updateEmailStatus(
    id: string,
    patch: {
      status: ConnectorAccountStatus
      lastSyncAt?: number | null
      lastErrorFriendly?: string | null
      lastErrorTech?: string | null
      trashFolder?: string | null
      sentFolder?: string | null
    },
    now: number,
  ): void {
    const row = this.db.prepare('SELECT * FROM email_accounts WHERE id = ?').get(id) as RawEmailRow | undefined
    if (row === undefined) return
    this.db.prepare(`
      UPDATE email_accounts
         SET status = ?,
             mail_uid = CASE WHEN ? = 'auth_expired' THEN NULL ELSE mail_uid END,
             mail_validity = CASE WHEN ? = 'auth_expired' THEN NULL ELSE mail_validity END,
             mail_revision = mail_revision + CASE WHEN ? = 'auth_expired' THEN 1 ELSE 0 END,
             last_sync_at = ?,
             last_error_friendly = ?,
             last_error_tech = ?,
             trash_folder = ?,
             sent_folder = ?,
             updated_at = ?
       WHERE id = ?
    `).run(
      patch.status, patch.status, patch.status, patch.status,
      patch.lastSyncAt !== undefined ? patch.lastSyncAt : row.last_sync_at,
      patch.lastErrorFriendly !== undefined ? patch.lastErrorFriendly : row.last_error_friendly,
      patch.lastErrorTech !== undefined ? patch.lastErrorTech : row.last_error_tech,
      patch.trashFolder !== undefined ? patch.trashFolder : row.trash_folder,
      patch.sentFolder !== undefined ? patch.sentFolder : row.sent_folder,
      now,
      id,
    )
  }

  setNewMailEnabled(id: string, enabled: boolean): void {
    this.db.prepare(`UPDATE email_accounts SET new_mail_enabled=?, mail_revision=mail_revision+1,
      mail_uid=NULL, mail_validity=NULL WHERE id=? AND new_mail_enabled<>?`).run(+enabled, id, +enabled)
  }

  mailCursor(account: EmailAccountView) {
    return this.db.prepare(`SELECT mail_revision AS revision, mail_uid AS uid, mail_validity AS validity
      FROM email_accounts WHERE id=? AND account_epoch=? AND status='connected' AND new_mail_enabled=1`)
      .get(account.id, account.accountEpoch) as { revision: number; uid: number | null; validity: string | null } | undefined
  }

  advanceMail(account: EmailAccountView, revision: number, validity: string, uid: number): boolean {
    return this.db.prepare(`UPDATE email_accounts SET mail_revision=mail_revision+1, mail_uid=?, mail_validity=?
      WHERE id=? AND account_epoch=? AND mail_revision=? AND status='connected' AND new_mail_enabled=1`)
      .run(uid, validity, account.id, account.accountEpoch, revision).changes === 1
  }

  claimMail(account: EmailAccountView, validity: string, uid: number): boolean {
    return this.db.prepare('INSERT OR IGNORE INTO mail_notified VALUES (?, ?, ?, ?)')
      .run(account.id, account.accountEpoch, validity, uid).changes === 1
  }

  deleteEmailAccount(id: string): void {
    this.db.prepare('DELETE FROM mail_notified WHERE account_id=?').run(id)
    this.db.prepare('DELETE FROM email_accounts WHERE id = ?').run(id)
  }

  listExtensions(hasSecret: (ref: string) => boolean): ExternalExtensionView[] {
    if (this.closed) return []
    const rows = this.db.prepare('SELECT * FROM external_extensions ORDER BY updated_at DESC').all() as unknown as RawExtRow[]
    return rows.map((row) => ({
      id: row.id,
      presetId: row.preset_id,
      name: row.name,
      description: row.description,
      transport: 'streamable-http',
      tools: parseJson<ExternalExtensionView['tools']>(row.tools_json) ?? [],
      url: row.url,
      enabled: row.enabled === 1,
      status: (row.status === 'connected' || row.status === 'auth_expired' || row.status === 'error' || row.status === 'disabled'
        ? row.status
        : 'error') satisfies ConnectorAccountStatus,
      hasSecret: hasSecret(`ext:${row.id}`),
      lastErrorFriendly: row.last_error_friendly,
      updatedAt: row.updated_at,
    }))
  }

  upsertExtension(ext: Omit<ExternalExtensionView, 'hasSecret'>, hasSecret: (ref: string) => boolean): ExternalExtensionView {
    this.db.prepare(`
      INSERT INTO external_extensions (id, preset_id, name, description, url, enabled, status, last_error_friendly, updated_at, tools_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        tools_json = excluded.tools_json,
        preset_id = excluded.preset_id,
        name = excluded.name,
        description = excluded.description,
        url = excluded.url,
        enabled = excluded.enabled,
        status = excluded.status,
        last_error_friendly = excluded.last_error_friendly,
        updated_at = excluded.updated_at
    `).run(
      ext.id,
      ext.presetId,
      ext.name,
      ext.description,
      ext.url,
      ext.enabled ? 1 : 0,
      ext.status,
      ext.lastErrorFriendly,
      ext.updatedAt, JSON.stringify(ext.tools ?? []),
    )
    return this.listExtensions(hasSecret).find((item) => item.id === ext.id)!
  }

  deleteExtension(id: string): void {
    this.db.prepare('DELETE FROM external_extensions WHERE id = ?').run(id)
  }

  getHabit(skillId: string): string {
    const row = this.db.prepare('SELECT rules_text FROM skill_habits WHERE skill_id = ?').get(skillId) as { rules_text: string } | undefined
    return row?.rules_text ?? ''
  }

  listHabits(): Record<string, string> {
    const rows = this.db.prepare('SELECT skill_id, rules_text FROM skill_habits').all() as unknown as Array<{ skill_id: string; rules_text: string }>
    const out: Record<string, string> = {}
    for (const row of rows) out[row.skill_id] = row.rules_text
    return out
  }

  saveHabit(skillId: string, rulesText: string, now: number): void {
    this.db.prepare(`
      INSERT INTO skill_habits (skill_id, rules_text, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(skill_id) DO UPDATE SET
        rules_text = excluded.rules_text,
        updated_at = excluded.updated_at
    `).run(skillId, rulesText, now)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    if (!this.shared) this.db.close()
  }
}

export interface StoredApprovalPayload {
  readonly remote?: { kind: 'calendar'; data: unknown } | {
    kind: 'mcp'; id: string; name: string; revision: number; url: string; args: Record<string, unknown>
  }
  readonly localAction?: LocalActionApprovalPlan
  readonly externalWrite?: ExternalWritePreview
  readonly driveDraft?: {
    sourceStat?: import('./contract.ts').DriveFileStat
    targetStat?: import('./contract.ts').DriveFileStat
    clipping?: ClippingInput; content?: string; hash?: string; sourceVersion?: string; targetVersion?: string
    imageAttachment?: { attachmentId: string; ext: PhotoExtension; sha256: string; imagePath: string; bytes: number }
  }
  readonly emailSend?: EmailSendPreview & { readonly bodyText: string }
  readonly emailBatchTrash?: EmailBatchTrashPreview
}

export interface StoredApprovalUndo {
  readonly accountIdentityHash: string
  readonly accountEpoch: number
  readonly kind: 'email_batch_trash'
  readonly accountId: string
  readonly sourceFolder: string
  readonly trashFolder: string
  readonly uids: readonly string[]
}

export class AssistantApprovalsStore {
  private readonly db: DatabaseSync
  private closed = false

  constructor(dbPath: string) {
    this.db = openSecureDb(dbPath)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS approval_tickets (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        session_id TEXT NOT NULL,
        task_id TEXT,
        args_digest TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        undo_json TEXT,
        undone_at INTEGER,
        result_summary TEXT,
        error_friendly TEXT,
        error_tech TEXT,
        resolved_by_device_id TEXT,
        expires_at INTEGER NOT NULL,
        resolved_at INTEGER,
        created_at INTEGER NOT NULL
      ) STRICT;

      CREATE INDEX IF NOT EXISTS approval_tickets_status_idx
        ON approval_tickets (status, created_at DESC);

      CREATE INDEX IF NOT EXISTS approval_tickets_task_idx
        ON approval_tickets (task_id);
    `)
    this.transaction(() => {
      const columns = new Set(this.db.prepare('PRAGMA table_info(approval_tickets)').all().map(c => c.name))
      const definitions = {
        action_no: 'INTEGER', task_attempt: 'INTEGER', task_resumed_at: 'INTEGER', account_id: 'TEXT', account_identity_hash: 'TEXT',
        account_epoch: 'INTEGER', reconcile_note: 'TEXT',
        execution_state: "TEXT NOT NULL DEFAULT 'idle'", undo_state: "TEXT NOT NULL DEFAULT 'none'",
      }
      for (const [name, type] of Object.entries(definitions)) {
        if (!columns.has(name)) this.db.exec(`ALTER TABLE approval_tickets ADD COLUMN ${name} ${type}`)
      }
      // 旧票无法证明创建时的主机或账号，不能拿当前邮箱补签。保留历史结果供核对。
      this.db.exec(`
        UPDATE approval_tickets SET account_id = COALESCE(json_extract(payload_json, '$.emailSend.accountId'),
          json_extract(payload_json, '$.emailBatchTrash.accountId')) WHERE kind!='local_action' AND account_id IS NULL AND json_valid(payload_json);
        UPDATE approval_tickets SET execution_state = CASE
          WHEN result_summary IS NULL THEN 'unknown'
          WHEN error_friendly IS NOT NULL THEN 'failed' ELSE 'succeeded' END
          WHERE status = 'approved' AND execution_state = 'idle';
        UPDATE approval_tickets SET undo_state = CASE WHEN result_summary LIKE '已撤销%' THEN 'succeeded' ELSE 'unknown' END,
          undone_at = CASE WHEN result_summary LIKE '已撤销%' THEN undone_at ELSE NULL END
          WHERE undone_at IS NOT NULL AND undo_state = 'none';
        UPDATE approval_tickets SET undo_json = NULL WHERE account_identity_hash IS NULL AND undo_json IS NOT NULL;
        UPDATE approval_tickets SET status='superseded', result_summary='旧卡未绑定邮箱身份，请重新发起。'
          WHERE kind!='local_action' AND account_identity_hash IS NULL AND status='pending' AND NOT EXISTS (
            SELECT 1 FROM approval_tickets other WHERE other.task_id=approval_tickets.task_id
              AND other.id!=approval_tickets.id AND other.status!='superseded');
        DROP INDEX IF EXISTS approval_one_per_attempt;
        CREATE UNIQUE INDEX IF NOT EXISTS approval_one_per_action ON approval_tickets(task_id, action_no)
          WHERE task_id IS NOT NULL AND action_no IS NOT NULL AND status != 'superseded';
        CREATE INDEX IF NOT EXISTS approval_account_idx ON approval_tickets(account_id);
      `)
    })
  }

  openAccountStore(path: string): AssistantConnectorsStore {
    return new AssistantConnectorsStore(path, this.db)
  }

  transaction<T>(run: () => T): T {
    return atomic(this.db, run)
  }

  private toView(row: RawApprovalRow, now: number): ApprovalTicketView {
    const payload = parseJson<StoredApprovalPayload>(row.payload_json) ?? {}
    let status: ApprovalTicketStatus = (
      row.status === 'pending'
      || row.status === 'approved'
      || row.status === 'rejected'
      || row.status === 'expired'
      || row.status === 'superseded'
        ? row.status
        : 'expired'
    )
    if (status === 'pending' && now >= row.expires_at) {
      status = 'expired'
    }
    const emailSendView = payload.emailSend === undefined
      ? undefined
      : (() => {
          const fullBody = typeof payload.emailSend.bodyText === 'string'
            ? payload.emailSend.bodyText
            : payload.emailSend.bodyPreview
          return {
            accountId: payload.emailSend.accountId,
            accountLabel: payload.emailSend.accountLabel,
            fromAddress: payload.emailSend.fromAddress,
            to: payload.emailSend.to,
            subject: payload.emailSend.subject,
            bodyPreview: payload.emailSend.bodyPreview,
            bodyText: fullBody,
            bodyLength: Array.from(fullBody).length,
          }
        })()
    return {
      id: row.id,
      kind: row.kind as ApprovalActionKind,
      status,
      title: row.title,
      summary: row.summary,
      sessionId: row.session_id,
      taskId: row.task_id,
      taskAttempt: row.task_attempt,
      taskResumedAt: row.task_resumed_at,
      accountId: row.account_id,
      accountIdentityHash: row.account_identity_hash,
      accountEpoch: row.account_epoch,
      executionState: row.execution_state,
      undoState: row.undo_state,
      reconcileNote: row.reconcile_note,
      argsDigest: row.args_digest,
      ...(emailSendView === undefined ? {} : { emailSend: emailSendView }),
      ...(payload.localAction ? { localAction: payload.localAction } : {}),
      ...(payload.externalWrite ? { externalWrite: payload.externalWrite } : {}),
      ...(payload.emailBatchTrash === undefined ? {} : { emailBatchTrash: payload.emailBatchTrash }),
      undoAvailable: row.undo_state === 'none' && row.undo_json !== null && row.undone_at === null && row.status === 'approved',
      undoneAt: row.undone_at,
      resultSummary: row.result_summary,
      errorFriendly: row.error_friendly,
      errorTech: row.error_tech,
      resolvedByDeviceId: row.resolved_by_device_id,
      expiresAt: row.expires_at,
      resolvedAt: row.resolved_at,
      createdAt: row.created_at,
    }
  }

  insertTicket(input: {
    id: string
    kind: ApprovalActionKind
    title: string
    summary: string
    sessionId: string
    taskId?: string | null
    actionNo?: number | null
    taskAttempt?: number | null
    account: EmailAccountView | CloudDriveAccountView | null
    argsDigest: string
    payload: StoredApprovalPayload
    expiresAt: number
    createdAt: number
  }, check: () => void): ApprovalTicketView {
    return this.transaction(() => {
      check()
      this.db.prepare(`
        INSERT INTO approval_tickets (
          id, kind, status, title, summary, session_id, task_id,
          action_no, task_attempt, account_id, account_identity_hash, account_epoch,
          args_digest, payload_json, expires_at, created_at
        ) VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        input.id,
        input.kind,
        input.title,
        input.summary,
        input.sessionId,
        input.taskId ?? null,
        input.actionNo ?? null,
        input.taskAttempt ?? null,
        input.account?.id ?? null,
        input.account?.accountIdentityHash ?? null,
        input.account?.accountEpoch ?? null,
        input.argsDigest,
        JSON.stringify(input.payload),
        input.expiresAt,
        input.createdAt,
      )
      return this.getTicket(input.id, input.createdAt)!
    })
  }

  getTicket(id: string, now = Date.now()): ApprovalTicketView | undefined {
    if (this.closed) return undefined
    const row = this.db.prepare('SELECT * FROM approval_tickets WHERE id = ?').get(id) as unknown as RawApprovalRow | undefined
    return row === undefined ? undefined : this.toView(row, now)
  }

  getRawPayload(id: string): StoredApprovalPayload | undefined {
    const row = this.db.prepare('SELECT payload_json FROM approval_tickets WHERE id = ?').get(id) as { payload_json: string } | undefined
    return parseJson<StoredApprovalPayload>(row?.payload_json)
  }

  getRawUndo(id: string): StoredApprovalUndo | undefined {
    const row = this.db.prepare('SELECT undo_json FROM approval_tickets WHERE id = ?').get(id) as { undo_json: string | null } | undefined
    return parseJson<StoredApprovalUndo>(row?.undo_json)
  }

  listTickets(options?: { sessionId?: string; status?: ApprovalTicketStatus; limit?: number; now?: number }): ApprovalTicketView[] {
    if (this.closed) return []
    const now = options?.now ?? Date.now()
    const limit = Math.min(100, Math.max(1, options?.limit ?? 40))
    const rows = options?.sessionId !== undefined
      ? (this.db.prepare('SELECT * FROM approval_tickets WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?').all(options.sessionId, limit) as unknown as RawApprovalRow[])
      : (this.db.prepare('SELECT * FROM approval_tickets ORDER BY created_at DESC, rowid DESC LIMIT ?').all(limit) as unknown as RawApprovalRow[])
    const mapped = rows.map((row) => this.toView(row, now))
    return options?.status === undefined ? mapped : mapped.filter((item) => item.status === options.status)
  }

  /**
   * 原子抢占审批票（`BEGIN IMMEDIATE` + 条件 `status='pending'`），
   * 确保并发双击或双端同时点击最多只有一次能执行外部动作。
   */
  claimPending(
    id: string,
    targetStatus: 'approved' | 'rejected',
    deviceId: string | null,
    now: number,
    check?: (ticket: ApprovalTicketView) => void,
    selection?: { selectedGroupIds?: readonly string[]; selectedUids?: readonly string[] },
  ): { ok: true; ticket: ApprovalTicketView } | { ok: false; reason: string; current?: ApprovalTicketView; expiredNow?: boolean } {
    return this.transaction(() => {
      const row = this.db.prepare('SELECT * FROM approval_tickets WHERE id = ?').get(id) as unknown as RawApprovalRow | undefined
      if (!row) return { ok: false, reason: '找不到这张审批卡片' }
      if (row.status !== 'pending') {
        return { ok: false, reason: '这张审批卡片已在其他设备处理过', current: this.toView(row, now) }
      }
      if (now >= row.expires_at) {
        this.db.prepare("UPDATE approval_tickets SET status = 'expired', resolved_at = ? WHERE id = ?").run(now, id)
        return { ok: false, reason: '这张审批卡片已过期，请重新发起', current: this.getTicket(id, now), expiredNow: true }
      }
      const ticket = this.toView(row, now)
      check?.(ticket)
      let payload = row.payload_json
      if (targetStatus === 'approved' && ticket.emailBatchTrash) {
        const plan = ticket.emailBatchTrash
        // 只允许从原票内取子集。先持久化实际确认的 UID，崩溃后可精确核对。
        const selectedUids = plan.groups
          .filter(group => !selection?.selectedGroupIds || selection.selectedGroupIds.includes(group.id))
          .flatMap(group => group.items.map(item => item.uid))
          .filter(uid => !selection?.selectedUids || selection.selectedUids.includes(uid))
        payload = JSON.stringify({ emailBatchTrash: { ...plan, selectedUids } })
      }
      this.db.prepare(`
        UPDATE approval_tickets SET status=?, execution_state=?, resolved_by_device_id=?, resolved_at=?, payload_json=?
        WHERE id = ? AND status = 'pending'
      `).run(targetStatus, targetStatus === 'approved' ? 'executing' : 'idle', deviceId, now, payload, id)
      return { ok: true, ticket: this.getTicket(id, now)! }
    })
  }

  recordExecutionOutcome(id: string, outcome: {
    executionState: 'succeeded' | 'partial' | 'failed' | 'idle' | 'unknown'
    resultSummary: string | null
    errorFriendly?: string | null
    errorTech?: string | null
    undo?: StoredApprovalUndo | null
  }): ApprovalTicketView | undefined {
    this.db.prepare(`
      UPDATE approval_tickets
         SET execution_state = ?, result_summary = ?,
             error_friendly = ?,
             error_tech = ?,
             undo_json = ?
       WHERE id = ? AND (execution_state = 'executing' OR status = 'rejected')
    `).run(
      outcome.executionState,
      outcome.resultSummary,
      outcome.errorFriendly ?? null,
      outcome.errorTech ?? null,
      outcome.undo === undefined || outcome.undo === null ? null : JSON.stringify(outcome.undo),
      id,
    )
    return this.getTicket(id)
  }

  claimUndo(id: string, now: number, check?: (ticket: ApprovalTicketView, undo: StoredApprovalUndo) => void): { ok: true; undo: StoredApprovalUndo } | { ok: false; code: 'cannot_undo' | 'already_undone'; reason: string } {
    return this.transaction(() => {
      const ticket = this.getTicket(id, now)
      const undo = this.getRawUndo(id)
      if (!ticket?.undoAvailable || !undo?.uids.length) {
        return { ok: false, code: ticket?.undoneAt ? 'already_undone' : 'cannot_undo', reason: '这次清理无法再次撤销，请核对邮箱。' }
      }
      check?.(ticket, undo)
      this.db.prepare("UPDATE approval_tickets SET undo_state='executing' WHERE id=?").run(id)
      return { ok: true, undo }
    })
  }

  finishUndo(id: string, state: 'succeeded' | 'failed' | 'unknown', summary: string, now: number): ApprovalTicketView {
    this.db.prepare(`
      UPDATE approval_tickets SET undo_state=?, undone_at=?, result_summary=?, undo_json=NULL
      WHERE id=? AND undo_state='executing'
    `).run(state, state === 'succeeded' ? now : null, summary, id)
    return this.getTicket(id, now)!
  }

  hasUncertainAction(taskId: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM approval_tickets WHERE task_id=? AND status='approved'
      AND execution_state IN ('executing','unknown') LIMIT 1`).get(taskId)
  }

  // 开票和抢占都在 BEGIN IMMEDIATE 内复查。旧票没有动作号，按首次动作保守处理。
  blocksTaskAction(taskId: string, actionNo: number, exceptId?: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM approval_tickets WHERE task_id=? AND id<>? AND status!='superseded'
      AND (status='pending' OR execution_state IN ('executing','unknown')
        OR COALESCE(action_no,1)>=?) LIMIT 1`).get(taskId, exceptId ?? '', actionNo)
  }

  // 仅处理旧版跨轮次重复卡。清理可能只确认过部分 UID，不能仅凭候选列表相同推断已清理。
  retireProvenDuplicates(now: number): string[] {
    const rows = this.db.prepare(`UPDATE approval_tickets AS p SET status='superseded', resolved_at=?,
      result_summary='此前已成功执行同一操作，未重复执行。'
      WHERE p.task_id IS NOT NULL AND p.action_no IS NULL AND p.status='pending' AND p.args_digest!=''
      AND EXISTS (SELECT 1 FROM approval_tickets s WHERE s.task_id=p.task_id AND s.action_no IS NULL
        AND s.status='approved' AND s.execution_state='succeeded' AND s.undo_state='none'
        AND s.account_id=p.account_id AND s.account_epoch=p.account_epoch
        AND s.account_identity_hash=p.account_identity_hash AND s.kind=p.kind AND s.args_digest=p.args_digest
        AND s.task_attempt < p.task_attempt AND s.created_at <= p.created_at
        AND s.resolved_at IS NOT NULL AND s.resolved_at <= p.created_at
        AND ((s.kind='email_send' AND s.payload_json=p.payload_json)
          OR (s.kind='email_batch_trash' AND json_valid(s.payload_json)
            AND json_array_length(s.payload_json,'$.emailBatchTrash.selectedUids') > 0
            AND json_array_length(s.payload_json,'$.emailBatchTrash.selectedUids') =
                json_extract(s.payload_json,'$.emailBatchTrash.totalCount'))))
      RETURNING id`).all(now) as Array<{ id: string }>
    return rows.map(r => r.id)
  }

  recoverInFlightApprovals(): void {
    this.db.exec(`
      UPDATE approval_tickets SET execution_state=CASE WHEN execution_state='executing' THEN 'unknown' ELSE execution_state END,
        undo_state=CASE WHEN undo_state='executing' THEN 'unknown' ELSE undo_state END,
        result_summary='操作中断，结果未知，请到对应账户核对。系统不会自动重试。'
        WHERE execution_state='executing' OR undo_state='executing'
    `)
  }

  reconcile(id: string, outcome: 'succeeded' | 'failed', now: number): ApprovalTicketView | undefined {
    return this.transaction(() => {
      const ticket = this.getTicket(id, now)
      if (ticket?.status !== 'approved' || (outcome !== 'succeeded' && outcome !== 'failed')) return
      const undo = ticket.undoState === 'unknown'
      if (!undo && ticket.executionState !== 'unknown') return
      const note = `已人工核对，${undo ? '撤销' : '操作'}${outcome === 'succeeded' ? '已成功' : '未生效'}。`
      this.db.prepare(`UPDATE approval_tickets SET ${undo ? 'undo_state' : 'execution_state'}=?,
        reconcile_note=?, result_summary=?, error_friendly=NULL, error_tech=NULL, undo_json=NULL, undone_at=? WHERE id=?`)
        .run(outcome, note, note, undo && outcome === 'succeeded' ? now : null, id)
      return this.getTicket(id, now)
    })
  }

  markTaskResumed(id: string, now: number): void {
    this.db.prepare('UPDATE approval_tickets SET task_resumed_at=? WHERE id=? AND task_resumed_at IS NULL').run(now, id)
  }

  taskTicket(taskId: string, attempt: number, now: number, legacy = false, actionNo?: number): ApprovalTicketView | undefined {
    // 有动作编号的任务优先按动作查回执。轮次只用于旧卡兼容和拦截已过时的运行。
    if (actionNo !== undefined) {
      const current = this.db.prepare(`SELECT * FROM approval_tickets WHERE task_id=? AND action_no=?
        ORDER BY (status!='superseded') DESC, created_at DESC, rowid DESC LIMIT 1`)
        .get(taskId, actionNo) as unknown as RawApprovalRow | undefined
      if (current) return this.toView(current, now)
    }
    const row = this.db.prepare(`SELECT * FROM approval_tickets WHERE task_id=? AND
      (task_attempt=? OR (? AND task_attempt IS NULL)) ORDER BY (task_attempt IS NOT NULL) DESC,
      (status != 'superseded') DESC, created_at DESC, rowid DESC LIMIT 1`).get(taskId, attempt, +legacy) as unknown as RawApprovalRow | undefined
    return row && this.toView(row, now)
  }

  byIds(ids: readonly string[], now: number): ApprovalTicketView[] {
    if (!ids.length) return []
    const rows = this.db.prepare('SELECT * FROM approval_tickets WHERE id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(ids)) as unknown as RawApprovalRow[]
    return rows.map(row => this.toView(row, now))
  }

  recent(now: number): ApprovalTicketView[] {
    const rows = this.db.prepare(`SELECT * FROM approval_tickets WHERE status!='pending' OR expires_at<=?
      ORDER BY created_at DESC, rowid DESC LIMIT 30`).all(now) as unknown as RawApprovalRow[]
    return rows.map(row => this.toView(row, now))
  }

  pendingTaskTickets(now: number): ApprovalTicketView[] {
    // 包括停机期间到期、尚未巡检的票，先恢复等待，才能消费随后的超时回调。
    const rows = this.db.prepare("SELECT * FROM approval_tickets WHERE status='pending' AND task_id IS NOT NULL")
      .all() as unknown as RawApprovalRow[]
    return rows.map(row => this.toView(row, now))
  }

  pending(now: number): ApprovalTicketView[] {
    const rows = this.db.prepare("SELECT * FROM approval_tickets WHERE status='pending' AND expires_at>? ORDER BY created_at DESC, rowid DESC")
      .all(now) as unknown as RawApprovalRow[]
    return rows.map(row => this.toView(row, now))
  }

  supersedeByAccount(id: string, now: number): ApprovalTicketView[] {
    this.db.prepare('UPDATE approval_tickets SET undo_json=NULL WHERE account_id=?').run(id)
    const rows = this.db.prepare(`UPDATE approval_tickets SET status='superseded', resolved_at=?,
      result_summary=CASE WHEN kind='external_write' THEN '网盘已变更或断开，确认卡已作废。' ELSE '邮箱已变更或断开，确认卡已作废。' END WHERE account_id=? AND status='pending' RETURNING *`)
      .all(now, id) as unknown as RawApprovalRow[]
    return rows.map(row => this.toView(row, now))
  }

  expirePendingTickets(now: number): ApprovalTicketView[] {
    if (this.closed) return []
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const rows = this.db
        .prepare("SELECT id FROM approval_tickets WHERE status = 'pending' AND expires_at <= ?")
        .all(now) as unknown as Array<{ id: string }>
      if (rows.length === 0) {
        this.db.exec('COMMIT')
        return []
      }
      this.db.prepare(`
        UPDATE approval_tickets
           SET status = 'expired',
               resolved_at = ?,
               result_summary = COALESCE(result_summary, '超过确认有效期未处理，未执行该操作。')
         WHERE status = 'pending' AND expires_at <= ?
      `).run(now, now)
      const ids = rows.map((row) => row.id)
      const updated: ApprovalTicketView[] = []
      const stmt = this.db.prepare('SELECT * FROM approval_tickets WHERE id = ?')
      for (const id of ids) {
        const row = stmt.get(id) as unknown as RawApprovalRow | undefined
        if (row !== undefined) updated.push(this.toView(row, now))
      }
      this.db.exec('COMMIT')
      return updated
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // ignore rollback failure
      }
      throw error
    }
  }

  supersedeByTask(taskId: string, now: number, ticketId?: string): string[] {
    const rows = this.db.prepare(`UPDATE approval_tickets SET status='superseded', resolved_at=?,
      result_summary='原任务已调整或取消，此审批已作废' WHERE task_id=? AND status='pending' AND (? IS NULL OR id=?) RETURNING id`)
      .all(now, taskId, ticketId ?? null, ticketId ?? null) as Array<{ id: string }>
    return rows.map(row => row.id)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }
}
