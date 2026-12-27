import { chmodSync, closeSync, mkdirSync, openSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES, MAX_CENTS } from './contract.ts'

export function openDailyStore(path: string): DatabaseSync {
  // 创建主文件时就限制权限，避免在 WAL 创建后才收紧。
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    closeSync(openSync(path, 'a', 0o600))
    chmodSync(path, 0o600)
  }
  const db = new DatabaseSync(path)
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS todos (
        id TEXT PRIMARY KEY, title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
        notes TEXT NOT NULL CHECK(length(notes)<=500),
        status TEXT NOT NULL CHECK(status IN ('open','done')),
        priority TEXT NOT NULL CHECK(priority IN ('normal','high')),
        due_date TEXT, completed_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        CHECK ((status='done') = (completed_at IS NOT NULL))
      ) STRICT;
      CREATE INDEX IF NOT EXISTS todo_due ON todos(status, priority, due_date, created_at DESC);
      CREATE INDEX IF NOT EXISTS todo_done ON todos(status, completed_at DESC);
      CREATE TABLE IF NOT EXISTS ledger_entries (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('expense','income')),
        amount_cents INTEGER NOT NULL CHECK(amount_cents BETWEEN 1 AND ${MAX_CENTS}),
        category TEXT NOT NULL, entry_date TEXT NOT NULL, note TEXT NOT NULL CHECK(length(note)<=200),
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS ledger_date ON ledger_entries(entry_date DESC, created_at DESC);
      CREATE INDEX IF NOT EXISTS ledger_kind ON ledger_entries(kind, category, entry_date);
      CREATE TABLE IF NOT EXISTS ledger_categories (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('expense','income')),
        name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 20),
        sort_order INTEGER NOT NULL DEFAULT 0, is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0,1)),
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(kind,name)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS ledger_budgets (
        id TEXT PRIMARY KEY, month TEXT NOT NULL, category TEXT NOT NULL,
        amount_cents INTEGER NOT NULL CHECK(amount_cents BETWEEN 1 AND ${MAX_CENTS}),
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(month,category)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS ledger_rules (
        id TEXT PRIMARY KEY, keyword TEXT NOT NULL CHECK(length(keyword) BETWEEN 1 AND 40),
        kind TEXT NOT NULL CHECK(kind IN ('expense','income')),
        category TEXT NOT NULL CHECK(length(category) BETWEEN 1 AND 20), priority INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(kind,keyword)
      ) STRICT;
    `)
    for (const table of ['todos', 'ledger_entries']) {
      if (!db.prepare(`PRAGMA table_info(${table})`).all().some(col => col.name === 'version')) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN version INTEGER NOT NULL DEFAULT 1`)
      }
    }
    // 每个方向必有不可删除的「其他」，仅首次建表补齐默认和历史分类。
    if (!db.prepare('SELECT 1 FROM ledger_categories LIMIT 1').get()) {
      const now = Date.now()
      const seed = db.prepare('INSERT INTO ledger_categories VALUES(?,?,?,?,1,?,?)')
      for (const [kind, names] of [['expense', EXPENSE_CATEGORIES], ['income', INCOME_CATEGORIES]] as const) {
        names.forEach((name, i) => seed.run(randomUUID(), kind, name, i, now, now))
      }
      db.prepare(`INSERT INTO ledger_categories(id,kind,name,sort_order,created_at,updated_at)
        SELECT lower(hex(randomblob(16))),kind,category,100,?,? FROM ledger_entries
        WHERE length(category) BETWEEN 1 AND 20 GROUP BY kind,category ON CONFLICT(kind,name) DO NOTHING`).run(now, now)
    }
    db.exec('COMMIT')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
