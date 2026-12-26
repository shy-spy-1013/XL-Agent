import { chmodSync, closeSync, openSync, lstatSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite'
import type { ClippingRecord, ClippingSearchOptions } from './contract.ts'

function record(row: Record<string, SQLOutputValue>): ClippingRecord {
  return {
    id: String(row.id), kind: row.kind as ClippingRecord['kind'], title: String(row.title),
    topicSummary: String(row.topic_summary), category: row.category as ClippingRecord['category'],
    tags: JSON.parse(String(row.tags_json)), sourceUrl: row.source_url?.toString(), sourceLabel: row.source_label?.toString(),
    summary: String(row.summary), keyPoints: JSON.parse(String(row.key_points_json)),
    fields: JSON.parse(String(row.fields_json)), imageDrivePath: row.image_drive_path?.toString(),
    drivePath: row.drive_path?.toString(), sessionFileId: row.session_file_id?.toString(),
    beijingDate: String(row.beijing_date), createdAt: Number(row.created_at),
  }
}

export class ClippingsStore {
  private readonly db: DatabaseSync
  constructor(path: string) {
    if (path !== ':memory:') {
      const dir = dirname(path)
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      if (!lstatSync(dir).isDirectory()) throw new Error('剪藏目录不可用。')
      for (const name of [path, path + '-wal', path + '-shm']) {
        const stat = lstatSync(name, { throwIfNoEntry: false })
        if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('剪藏库文件不可用。')
      }
      // 生产路径为账号专属 HOME。禁止修改共享目录（例如 /tmp）的权限。
      if (dir !== '.' && !(lstatSync(dir).mode & 0o1000)) chmodSync(dir, 0o700)
      if (!lstatSync(path, { throwIfNoEntry: false })) closeSync(openSync(path, 'wx', 0o600))
      chmodSync(path, 0o600)
    }
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS clippings (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, topic_summary TEXT NOT NULL,
        category TEXT NOT NULL, tags_json TEXT NOT NULL, source_url TEXT, source_label TEXT,
        summary TEXT NOT NULL, key_points_json TEXT NOT NULL, drive_path TEXT, session_file_id TEXT,
        beijing_date TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS clipping_images (id TEXT PRIMARY KEY, bytes BLOB NOT NULL) STRICT;
      CREATE TRIGGER IF NOT EXISTS clippings_delete AFTER DELETE ON clippings BEGIN
        DELETE FROM clipping_images WHERE id=old.id;
        DELETE FROM clippings_fts WHERE rowid=old.rowid;
      END;
      CREATE VIRTUAL TABLE IF NOT EXISTS clippings_fts USING fts5(body, tokenize='trigram');
    `)
    try {
      this.db.exec('BEGIN IMMEDIATE')
      const columns = new Set(this.db.prepare('PRAGMA table_info(clippings)').all().map(c => c.name))
      if (!columns.has('fields_json')) this.db.exec("ALTER TABLE clippings ADD COLUMN fields_json TEXT NOT NULL DEFAULT '[]'")
      if (!columns.has('image_drive_path')) this.db.exec('ALTER TABLE clippings ADD COLUMN image_drive_path TEXT')
      const trigger = this.db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='clippings_index'").get()
      if (!columns.has('fields_json') || !columns.has('image_drive_path') || !String(trigger?.sql).includes('new.image_drive_path')) {
        const body = (prefix: string) => [
          'title', 'topic_summary', 'category', 'tags_json', 'source_url', 'source_label',
          'summary', 'key_points_json', 'fields_json', 'image_drive_path', 'drive_path', 'beijing_date',
        ].map(col => "coalesce(" + prefix + col + ",'')").join(' || char(10) || ')
        this.db.exec(`
          DROP TRIGGER IF EXISTS clippings_index;
          CREATE TRIGGER clippings_index AFTER INSERT ON clippings BEGIN
            INSERT INTO clippings_fts(rowid,body) VALUES (new.rowid, ${body('new.')});
          END;
          DELETE FROM clippings_fts;
          INSERT INTO clippings_fts(rowid,body) SELECT rowid, ${body('')} FROM clippings;
        `)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.close() // 未提交的迁移自动回滚
      throw error
    }
  }

  image(id: string) {
    return this.db.prepare('SELECT bytes FROM clipping_images WHERE id=?').get(id)?.bytes as Uint8Array | undefined
  }

  insert(r: ClippingRecord, image?: Uint8Array) {
    if (!image) return this.insertRecord(r)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.insertRecord(r)
      this.db.prepare('INSERT INTO clipping_images VALUES(?,?)').run(r.id, image)
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  private insertRecord(r: ClippingRecord) {
    this.db.prepare(`INSERT INTO clippings (id,kind,title,topic_summary,category,tags_json,source_url,source_label,
      summary,key_points_json,drive_path,session_file_id,beijing_date,created_at,fields_json,image_drive_path)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      r.id, r.kind, r.title, r.topicSummary, r.category, JSON.stringify(r.tags ?? []), r.sourceUrl ?? null,
      r.sourceLabel ?? null, r.summary, JSON.stringify(r.keyPoints), r.drivePath ?? null, r.sessionFileId ?? null,
      r.beijingDate, r.createdAt, JSON.stringify(r.fields ?? []), r.imageDrivePath ?? null)
  }

  delete(id: string) {
    return { deleted: !!this.db.prepare('DELETE FROM clippings WHERE id=?').run(id).changes }
  }

  getById(id: string) {
    const row = this.db.prepare('SELECT * FROM clippings WHERE id=?').get(id)
    return row && record(row)
  }

  search(query: string, options: ClippingSearchOptions) {
    const q = Array.from(query.trim()).slice(0, 128).join('')
    const limit = Math.min(50, Math.max(1, Math.trunc(options.limit ?? 10) || 10))
    const filters = ' WHERE (? IS NULL OR c.kind=?) AND (? IS NULL OR c.category=?)' +
      ' AND (? IS NULL OR EXISTS(SELECT 1 FROM json_each(c.tags_json) WHERE value=?))'
    const args = [options.kind ?? null, options.kind ?? null, options.category ?? null, options.category ?? null, options.tag || null, options.tag || null]
    const recent = 'c.created_at DESC,c.rowid DESC LIMIT ?'
    if (!q) return this.db.prepare('SELECT c.* FROM clippings c' + filters + ' ORDER BY ' + recent).all(...args, limit).map(record)

    // trigram 不收两个字。短词在同一份正文中做字面匹配，按命中数排序，整句永远优先。
    const terms = new Set<string>()
    for (const word of q.match(/[\p{L}\p{N}]+/gu) ?? []) {
      terms.add(word)
      for (const pair of word.matchAll(/(?=(\p{Script=Han}{2}))/gu)) terms.add(pair[1]!)
    }
    terms.delete(q)
    const exact = Array.from(q).length >= 3
      ? 'c.rowid IN (SELECT rowid FROM clippings_fts WHERE clippings_fts MATCH ?)'
      : 'instr(lower(f.body),lower(?))>0'
    const matches = Array.from(terms).slice(0, 64)
    const score = ['100*(' + exact + ')', ...matches.map(() => '(instr(lower(f.body),lower(?))>0)')].join('+')
    const sql = 'SELECT c.*, ' + score + ' AS score FROM clippings c JOIN clippings_fts f ON f.rowid=c.rowid' +
      filters + ' AND score>0 ORDER BY score DESC,' + recent
    return this.db.prepare(sql).all(Array.from(q).length >= 3 ? '"' + q.replaceAll('"', '""') + '"' : q,
      ...matches, ...args, limit).map(record)
  }

  close() { this.db.close() }
}
