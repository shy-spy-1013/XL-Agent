import { randomInt } from 'node:crypto'
import { chmodSync, closeSync, lstatSync, openSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { WeixinChannelStatus } from './contract.ts'

export interface Account {
  account_id: string
  owner_user_id: string
  api_base_url: string
  cdn_base_url: string
  status: WeixinChannelStatus
  push_enabled: number
  get_updates_buf: string
  last_inbound_at: number | null
  last_outbound_at: number | null
  last_error_friendly: string | null
  last_error_detail: string | null
}

export class ChannelStore {
  private db: DatabaseSync
  constructor(path: string) {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) closeSync(openSync(path, 'wx', 0o600))
    else if (!stat.isFile() || stat.nlink !== 1) throw new Error('通道数据库文件异常')
    chmodSync(path, 0o600)
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS channel_accounts (
        account_id TEXT PRIMARY KEY, channel TEXT UNIQUE NOT NULL, owner_user_id TEXT NOT NULL,
        api_base_url TEXT NOT NULL, cdn_base_url TEXT NOT NULL, status TEXT NOT NULL,
        push_enabled INTEGER NOT NULL DEFAULT 1, get_updates_buf TEXT NOT NULL DEFAULT '',
        last_inbound_at INTEGER, last_outbound_at INTEGER, last_error_friendly TEXT, last_error_detail TEXT,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS inbound_dedup (
        account_id TEXT, message_key TEXT, created_at INTEGER, PRIMARY KEY(account_id,message_key));
      CREATE TABLE IF NOT EXISTS approval_short_codes (
        code TEXT, ticket_id TEXT, account_id TEXT, created_at INTEGER, expires_at INTEGER, resolved_at INTEGER,
        PRIMARY KEY(account_id,code), UNIQUE(account_id,ticket_id));
      CREATE TABLE IF NOT EXISTS window_renewals (
        account_id TEXT PRIMARY KEY, last_inbound_at INTEGER NOT NULL, reminded_at INTEGER, consumed_at INTEGER);
      CREATE TABLE IF NOT EXISTS outbound_deliveries (
        event_key TEXT PRIMARY KEY, channel TEXT, account_id TEXT, status TEXT, fallback_reason TEXT, created_at INTEGER);
    `)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const columns = this.db.prepare('PRAGMA table_info(window_renewals)').all().map(row => row.name)
      if (!columns.includes('reminded_at')) this.db.exec('ALTER TABLE window_renewals ADD COLUMN reminded_at INTEGER')
      if (!columns.includes('consumed_at')) this.db.exec('ALTER TABLE window_renewals ADD COLUMN consumed_at INTEGER')
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      this.db.close()
      throw error
    }
  }
  account() {
    return this.db.prepare("SELECT * FROM channel_accounts WHERE channel='weixin'").get() as unknown as Account | undefined
  }
  bind(id: string, owner: string, api: string, cdn: string, now: number) {
    const old = this.account()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.clear()
      this.db.prepare(`INSERT INTO channel_accounts
        (account_id,channel,owner_user_id,api_base_url,cdn_base_url,status,push_enabled,created_at,updated_at)
        VALUES (?,'weixin',?,?,?,'connected',?,?,?)`).run(id, owner, api, cdn,
        old?.owner_user_id === owner ? old.push_enabled : 1, now, now)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  clear() {
    this.db.exec('DELETE FROM approval_short_codes; DELETE FROM window_renewals; DELETE FROM channel_accounts;')
  }
  status(status: WeixinChannelStatus, friendly: string | null, detail: string | null, now: number) {
    this.db.prepare('UPDATE channel_accounts SET status=?,last_error_friendly=?,last_error_detail=?,updated_at=?')
      .run(status, friendly, detail, now)
  }
  push(enabled: boolean, now: number) {
    this.db.prepare('UPDATE channel_accounts SET push_enabled=?,updated_at=?').run(Number(enabled), now)
  }
  cursor(buf: string, now: number) {
    this.db.prepare('UPDATE channel_accounts SET get_updates_buf=?,updated_at=?').run(buf, now)
  }
  inbound(id: string, key: string, now: number, sentAt: number): { accepted: boolean; pendingRenewal: boolean } {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const { changes } = this.db.prepare('INSERT OR IGNORE INTO inbound_dedup VALUES(?,?,?)').run(id, key, now)
      if (changes === 0) {
        this.db.exec('COMMIT')
        return { accepted: false, pendingRenewal: false }
      }
      const renewal = this.db.prepare('SELECT last_inbound_at, reminded_at, consumed_at FROM window_renewals WHERE account_id=?').get(id)
      let pendingRenewal = false
      // 首条新消息即消费提醒，即使是普通对话或提醒已过期，也不能再拦截下一条。
      if (renewal && renewal.consumed_at === null && sentAt > Number(renewal.last_inbound_at)) {
        this.db.prepare('UPDATE window_renewals SET consumed_at=? WHERE account_id=? AND consumed_at IS NULL').run(now, id)
        pendingRenewal = renewal.reminded_at === null || now - Number(renewal.reminded_at) <= 48 * 3600_000
      }
      this.db.prepare('UPDATE channel_accounts SET last_inbound_at=max(coalesce(last_inbound_at,0),?),updated_at=? WHERE account_id=?')
        .run(sentAt, now, id)
      this.db.exec('COMMIT')
      return { accepted: true, pendingRenewal }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  claimRenewal(id: string, inbound: number, now: number): boolean {
    return !!this.db.prepare(`INSERT INTO window_renewals(account_id, last_inbound_at, reminded_at, consumed_at)
      VALUES(?, ?, ?, NULL)
      ON CONFLICT(account_id) DO UPDATE SET last_inbound_at=excluded.last_inbound_at,
        reminded_at=excluded.reminded_at, consumed_at=NULL
      WHERE last_inbound_at < excluded.last_inbound_at`).run(id, inbound, now).changes
  }
  consumeRenewal(id: string, inbound: number, now: number): void {
    this.db.prepare('UPDATE window_renewals SET consumed_at=? WHERE account_id=? AND last_inbound_at=? AND consumed_at IS NULL')
      .run(now, id, inbound)
  }
  sent(id: string, now: number) {
    this.db.prepare('UPDATE channel_accounts SET last_outbound_at=?,updated_at=? WHERE account_id=?').run(now, now, id)
  }
  code(id: string, ticket: string, now: number, expires: number) {
    if (expires <= now) throw new Error('审批已过期')
    const existing = this.db.prepare('SELECT code,resolved_at FROM approval_short_codes WHERE account_id=? AND ticket_id=?').get(id, ticket)
    if (existing) {
      if (existing.resolved_at !== null) throw new Error('审批已处理')
      return String(existing.code)
    }
    // 保留已核销号码一段时间，避免延迟送达的回复误批另一张卡。
    this.db.prepare('DELETE FROM approval_short_codes WHERE expires_at<?').run(now - 7 * 86400000)
    const insert = this.db.prepare('INSERT OR IGNORE INTO approval_short_codes VALUES(?,?,?,?,?,NULL)')
    const start = randomInt(10000)
    for (let i = 0; i < 10000; i++) {
      const code = String((start + i) % 10000).padStart(4, '0')
      if (insert.run(code, ticket, id, now, expires).changes) return code
    }
    throw new Error('暂时没有可用短码')
  }
  consume(id: string, code: string, now: number, sentAt: number) {
    const row = this.db.prepare(`UPDATE approval_short_codes SET resolved_at=? WHERE account_id=? AND code=?
      AND resolved_at IS NULL AND expires_at>? AND created_at<=? RETURNING ticket_id`).get(now, id, code, now, sentAt)
    return row ? String(row.ticket_id) : undefined
  }
  resolved(ticket: string, now: number) {
    this.db.prepare('UPDATE approval_short_codes SET resolved_at=? WHERE ticket_id=? AND resolved_at IS NULL').run(now, ticket)
  }
  delivery(key: string, id: string, reason: string | undefined, now: number) {
    this.db.prepare("INSERT OR REPLACE INTO outbound_deliveries VALUES(?,'weixin',?,?,?,?)")
      .run(key, id, reason ? 'fallback' : 'sent', reason ?? null, now)
  }
  close() { this.db.close() }
}
