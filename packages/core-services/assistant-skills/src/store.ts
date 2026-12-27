import { chmodSync, closeSync, lstatSync, mkdirSync, openSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { PersonalSkillView, PersonalSkillRunView, SkillMailRunView, SkillRecordedWrite } from './contract.ts'

const skillsSql = `SELECT id,slug,name,summary,instructions,capabilities_json capabilities,trigger_mode triggerMode,
  mail_filter_json mailFilter,linked_schedule_id linkedScheduleId,linked_schedule_owned linkedScheduleOwned,enabled,version,created_at createdAt,
  updated_at updatedAt,last_run_at lastRunAt,last_run_status lastRunStatus,last_run_summary lastRunSummary FROM personal_skills`
const mailKey = 'skill_id=? AND account_id=? AND account_epoch=? AND uid_validity=? AND mail_uid=?'
type MailKey = Pick<SkillMailRunView, 'skillId' | 'accountId' | 'accountEpoch' | 'uidValidity' | 'mailUid'>
const key = (r: MailKey) => [r.skillId,r.accountId,r.accountEpoch,r.uidValidity,r.mailUid] as const

export class AssistantSkillsStore {
  private readonly db: DatabaseSync
  constructor(path: string) {
    if (path !== ':memory:') {
      const dir = dirname(path)
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      if (!lstatSync(dir).isDirectory()) throw new Error('流程卡目录异常。')
      chmodSync(dir, 0o700)
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        const stat = lstatSync(path + suffix, { throwIfNoEntry: false })
        if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('流程卡文件异常。')
        if (stat) chmodSync(path + suffix, 0o600)
        else if (!suffix) closeSync(openSync(path, 'wx', 0o600))
      }
    }
    this.db = new DatabaseSync(path)
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS personal_skills (
        id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, summary TEXT NOT NULL, instructions TEXT NOT NULL,
        capabilities_json TEXT NOT NULL, trigger_mode TEXT NOT NULL, mail_filter_json TEXT, linked_schedule_id TEXT UNIQUE,
        enabled INTEGER NOT NULL, version INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        last_run_at INTEGER, last_run_status TEXT, last_run_summary TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS skill_mail_cursors (
        account_id TEXT PRIMARY KEY, account_epoch INTEGER NOT NULL, uid_validity TEXT NOT NULL, last_uid INTEGER NOT NULL, updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS skill_mail_runs (
        id TEXT PRIMARY KEY, skill_id TEXT NOT NULL, account_id TEXT NOT NULL, account_epoch INTEGER NOT NULL,
        uid_validity TEXT NOT NULL, mail_uid INTEGER NOT NULL, beijing_day TEXT NOT NULL, stage TEXT NOT NULL,
        reason TEXT NOT NULL, summary TEXT NOT NULL, recorded_writes_json TEXT NOT NULL, created_at INTEGER NOT NULL,
        UNIQUE(skill_id,account_id,account_epoch,uid_validity,mail_uid)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS mail_quota ON skill_mail_runs(skill_id,beijing_day,stage);
      CREATE TABLE IF NOT EXISTS skill_runs (
        id TEXT PRIMARY KEY, skill_id TEXT NOT NULL, trigger_source TEXT NOT NULL, status TEXT NOT NULL,
        summary TEXT NOT NULL, bullets_json TEXT NOT NULL, recorded_writes_json TEXT NOT NULL, mail_uid INTEGER, created_at INTEGER NOT NULL
      ) STRICT;`)
    this.transaction(() => {
      if (!this.db.prepare('PRAGMA table_info(personal_skills)').all().some(c => c.name === 'linked_schedule_owned')) {
        this.db.exec('ALTER TABLE personal_skills ADD COLUMN linked_schedule_owned INTEGER NOT NULL DEFAULT 1')
      }
      if (!this.db.prepare('PRAGMA table_info(skill_runs)').all().some(c => c.name === 'fire_id')) {
        this.db.exec('ALTER TABLE skill_runs ADD COLUMN fire_id TEXT')
      }
      this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS skill_runs_fire_uidx ON skill_runs(fire_id) WHERE fire_id IS NOT NULL')
    })
  }
  close() { this.db.close() }
  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  skills(filter?: { by: 'id' | 'linked_schedule_id' | 'slug'; value: string }): PersonalSkillView[] {
    const query = filter ? ' WHERE ' + filter.by + '=?' : ' ORDER BY updated_at DESC,rowid DESC'
    return this.db.prepare(skillsSql + query).all(...(filter ? [filter.value] : [])).map(r =>
      ({ ...r, linkedScheduleOwned: !!r.linkedScheduleOwned, enabled: !!r.enabled, capabilities: JSON.parse(String(r.capabilities)), mailFilter: JSON.parse(String(r.mailFilter)) } as PersonalSkillView))
  }
  save(s: PersonalSkillView) {
    this.db.prepare(`INSERT INTO personal_skills (id,slug,name,summary,instructions,capabilities_json,trigger_mode,
      mail_filter_json,linked_schedule_id,enabled,version,created_at,updated_at,last_run_at,last_run_status,last_run_summary,
      linked_schedule_owned) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET slug=excluded.slug,name=excluded.name,summary=excluded.summary,instructions=excluded.instructions,
        capabilities_json=excluded.capabilities_json,trigger_mode=excluded.trigger_mode,mail_filter_json=excluded.mail_filter_json,
        linked_schedule_id=excluded.linked_schedule_id,linked_schedule_owned=excluded.linked_schedule_owned,enabled=excluded.enabled,version=excluded.version,updated_at=excluded.updated_at`)
      .run(s.id,s.slug,s.name,s.summary,s.instructions,JSON.stringify(s.capabilities),s.triggerMode,s.mailFilter && JSON.stringify(s.mailFilter),
        s.linkedScheduleId,Number(s.enabled),s.version,s.createdAt,s.updatedAt,s.lastRunAt,s.lastRunStatus,s.lastRunSummary,Number(s.linkedScheduleOwned !== false))
  }
  remove(id: string) { this.db.prepare('DELETE FROM personal_skills WHERE id=?').run(id) }
  cursor(id: string, epoch: number) {
    return this.db.prepare('SELECT last_uid uid,uid_validity validity FROM skill_mail_cursors WHERE account_id=? AND account_epoch=?')
      .get(id,epoch) as { uid: number; validity: string } | undefined
  }
  clearInactive(active: (accountId: string) => boolean) {
    for (const row of this.db.prepare('SELECT account_id FROM skill_mail_cursors').all()) {
      if (!active(String(row.account_id))) this.db.prepare('DELETE FROM skill_mail_cursors WHERE account_id=?').run(row.account_id)
    }
  }
  advance(id: string, epoch: number, validity: string, uid: number, now: number) {
    this.db.prepare(`INSERT INTO skill_mail_cursors VALUES (?,?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET
      account_epoch=excluded.account_epoch,uid_validity=excluded.uid_validity,last_uid=excluded.last_uid,updated_at=excluded.updated_at
      WHERE excluded.account_epoch<>account_epoch OR
        (excluded.account_epoch=account_epoch AND (excluded.uid_validity<>uid_validity OR excluded.last_uid>last_uid))`)
      .run(id,epoch,validity,uid,now)
  }
  stage(r: MailKey) {
    return this.db.prepare('SELECT stage FROM skill_mail_runs WHERE ' + mailKey).get(...key(r))?.stage
  }
  count(id: string, day: string) {
    return Number(this.db.prepare("SELECT count(*) n FROM skill_mail_runs WHERE skill_id=? AND beijing_day=? AND stage!='filtered_llm'").get(id,day)?.n)
  }
  claim(r: SkillMailRunView, limit: number) {
    return this.transaction(() => {
      if (r.stage === 'running' && this.count(r.skillId,r.beijingDay) >= limit) return false
      return this.db.prepare("INSERT OR IGNORE INTO skill_mail_runs VALUES (?,?,?,?,?,?,?,?,?,?,'[]',?)")
        .run(r.id,...key(r),r.beijingDay,r.stage,r.reason,r.summary,r.createdAt).changes === 1
    })
  }
  claimFire(fireId: string, skillId: string, id: string, now: number) {
    return this.db.prepare(`INSERT INTO skill_runs
      (id,skill_id,trigger_source,status,summary,bullets_json,recorded_writes_json,created_at,fire_id)
      VALUES (?,?,'schedule','running','','[]','[]',?,?)
      ON CONFLICT(fire_id) WHERE fire_id IS NOT NULL DO NOTHING`).run(id,skillId,now,fireId).changes === 1
  }

  findByFireId(fireId: string) {
    const row = this.db.prepare(`SELECT id,skill_id skillId,trigger_source triggerSource,status,summary,bullets_json bullets,
      recorded_writes_json recordedWrites,mail_uid mailUid,created_at createdAt FROM skill_runs WHERE fire_id=?`).get(fireId)
    if (!row) return undefined
    if (row.status === 'running') return { status: 'running' as const, id: String(row.id) }
    return { ...row, bullets: JSON.parse(String(row.bullets)), recordedWrites: JSON.parse(String(row.recordedWrites)) } as PersonalSkillRunView
  }

  record(run: PersonalSkillRunView) {
    this.transaction(() => {
      const writes = JSON.stringify(run.recordedWrites)
      this.db.prepare(`INSERT INTO skill_runs
        (id,skill_id,trigger_source,status,summary,bullets_json,recorded_writes_json,mail_uid,created_at)
        VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,summary=excluded.summary,
        bullets_json=excluded.bullets_json,recorded_writes_json=excluded.recorded_writes_json,created_at=excluded.created_at
        WHERE skill_runs.status='running'`).run(run.id,run.skillId,run.triggerSource,run.status,
        run.summary,JSON.stringify(run.bullets),writes,run.mailUid,run.createdAt)
      // 只裁剪旧回执，保留定时触发编号，避免旧派发重放。
      const expired = `SELECT rowid FROM skill_runs WHERE status!='running' ORDER BY created_at DESC,rowid DESC LIMIT -1 OFFSET 200`
      this.db.prepare(`DELETE FROM skill_runs WHERE fire_id IS NULL AND rowid IN (${expired})`).run()
      this.db.prepare(`UPDATE skill_runs SET recorded_writes_json='[]',bullets_json='[]',summary=''
        WHERE fire_id IS NOT NULL AND summary!='' AND rowid IN (${expired})`).run()
      this.db.prepare('UPDATE personal_skills SET last_run_at=?,last_run_status=?,last_run_summary=? WHERE id=?')
        .run(run.createdAt,run.status,run.summary,run.skillId)
      if (run.triggerSource === 'mail') this.db.prepare('UPDATE skill_mail_runs SET stage=?,reason=?,summary=?,recorded_writes_json=? WHERE id=?')
        .run(run.status,run.status === 'silent' ? run.summary : '',run.summary,writes,run.id)
    })
    return run
  }
  runs(skillId?: string, limit = 50): PersonalSkillRunView[] {
    return this.db.prepare(`SELECT id,skill_id skillId,trigger_source triggerSource,status,summary,bullets_json bullets,
      recorded_writes_json recordedWrites,mail_uid mailUid,created_at createdAt FROM skill_runs
      WHERE status!='running' AND (? IS NULL OR skill_id=?) ORDER BY created_at DESC,rowid DESC LIMIT ?`)
      .all(skillId ?? null,skillId ?? null,Math.min(200,Math.max(1,Math.trunc(limit) || 1)))
      .map(r => ({ ...r, bullets: JSON.parse(String(r.bullets)), recordedWrites: JSON.parse(String(r.recordedWrites)) } as PersonalSkillRunView))
  }
  findWrite(id: string): SkillRecordedWrite | undefined {
    for (const table of ['skill_runs','skill_mail_runs']) {
      const row = this.db.prepare(`SELECT j.value item FROM ${table} r,json_each(r.recorded_writes_json) j
        WHERE json_extract(j.value,'$.writeId')=? LIMIT 1`).get(id)
      if (row) return JSON.parse(String(row.item))
    }
  }
  private saveWrite(write: SkillRecordedWrite) {
    for (const table of ['skill_runs', 'skill_mail_runs']) {
      this.db.prepare(`UPDATE ${table} SET recorded_writes_json=json_set(recorded_writes_json,'$['||j.key||']',json(?))
        FROM (SELECT r.id,j.key FROM ${table} r,json_each(r.recorded_writes_json) j WHERE json_extract(j.value,'$.writeId')=?) j
        WHERE ${table}.id=j.id`).run(JSON.stringify(write), write.writeId)
    }
    return write
  }

  claimWriteUndo(writeId: string, now: number) {
    return this.transaction(() => {
      const write = this.findWrite(writeId)
      if (!write || write.undone || (write.undoState && !['idle','undoing'].includes(write.undoState))) return undefined
      const recovering = write.undoState === 'undoing'
      // 给在途操作保留短租约。过期重试只能做同样的条件撤销，旧持有者不能覆盖新结论。
      if (recovering && write.undoUpdatedAt !== undefined && now - write.undoUpdatedAt < 30_000) return undefined
      this.saveWrite({ ...write, undoState: 'undoing', undoUpdatedAt: now })
      return { write, recovering, claimedAt: now }
    })
  }

  finishWriteUndo(writeId: string, result: {
    claimedAt: number; now: number; status: 'undone' | 'missing' | 'conflict'; conflict?: SkillRecordedWrite['undoConflict']; note?: string
  }) {
    return this.transaction(() => {
      const write = this.findWrite(writeId)
      if (!write || write.undoState !== 'undoing' || write.undoUpdatedAt !== result.claimedAt) return write
      return this.saveWrite({ ...write, undone: result.status === 'undone', undoState: result.status,
        undoConflict: result.conflict, undoUpdatedAt: result.now, undoNote: result.note })
    })
  }

  markWriteUndone(id: string) {
    return this.transaction(() => {
      const write = this.findWrite(id)
      if (!write || write.undone || (write.undoState && write.undoState !== 'idle')) return false
      this.saveWrite({ ...write, undone: true, undoState: 'undone', undoUpdatedAt: Date.now() })
      return true
    })
  }
}
