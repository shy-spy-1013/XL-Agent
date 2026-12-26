import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'


/** 金额 / 轮数上限（null = 该项不限；至少设一项由调用方保证）。 */
export interface FriendLimitsInput {
  capCny: number | null
  capTurns: number | null
}

export type FriendStatus = 'invited' | 'active' | 'disabled' | 'revoked'

export interface FriendRow {
  id: string
  label: string
  username: string | null
  status: FriendStatus
  /** 每月金额上限（元）；null = 不限金额（只看轮数）。 */
  capCny: number | null
  /** 每月对话轮数上限；null = 不限轮数。 */
  capTurns: number | null
  lastTurns: number
  port: number
  createdAt: number
  lastSeenAt: number | null
  lastSpentCny: number
}

export const INVITE_TTL_MS = 7 * 24 * 3600_000
export const SESSION_TTL_MS = 30 * 24 * 3600_000
export const LOCK_THRESHOLD = 5
export const LOCK_MS = 15 * 60_000
export const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/u
export const MIN_PASSWORD_LENGTH = 8

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function newToken(): string {
  return randomBytes(32).toString('base64url')
}

const SCRYPT_KEYLEN = 32

export function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, SCRYPT_KEYLEN, (error, key) => {
      if (error !== null) reject(error)
      else resolve(`scrypt$${salt.toString('hex')}$${key.toString('hex')}`)
    })
  })
}

export function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, saltHex, keyHex] = stored.split('$')
  if (kind !== 'scrypt' || saltHex === undefined || keyHex === undefined) return Promise.resolve(false)
  const expected = Buffer.from(keyHex, 'hex')
  return new Promise((resolve) => {
    scrypt(password.normalize('NFKC'), Buffer.from(saltHex, 'hex'), expected.length, (error, key) => {
      resolve(error === null && key.length === expected.length && timingSafeEqual(key, expected))
    })
  })
}

export class GatewayStore {
  readonly db: DatabaseSync
  private readonly now: () => number

  constructor(path: string, now: () => number = () => Date.now()) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(path)
    this.now = now
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS friends (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        username TEXT UNIQUE,
        password_hash TEXT,
        status TEXT NOT NULL CHECK (status IN ('invited','active','disabled','revoked')),
        cap_cny REAL NOT NULL,
        port INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER,
        last_spent_cny REAL NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        locked_until INTEGER
      );
      CREATE TABLE IF NOT EXISTS invites (
        token_hash TEXT PRIMARY KEY,
        friend_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER,
        revoked_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        friend_id TEXT,
        owner INTEGER NOT NULL DEFAULT 0,
        expires_at INTEGER NOT NULL
      );
    `)
    this.db.exec(`CREATE TABLE IF NOT EXISTS owner_account (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      username TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`)
    const columns = (this.db.prepare('PRAGMA table_info(friends)').all() as Array<{ name: string }>).map((c) => c.name)
    if (!columns.includes('cap_turns')) this.db.exec('ALTER TABLE friends ADD COLUMN cap_turns INTEGER')
    if (!columns.includes('last_turns')) this.db.exec('ALTER TABLE friends ADD COLUMN last_turns INTEGER NOT NULL DEFAULT 0')
  }

  close(): void {
    this.db.close()
  }

  private row(raw: Record<string, unknown>): FriendRow {
    return {
      id: String(raw.id),
      label: String(raw.label),
      username: raw.username === null ? null : String(raw.username),
      status: String(raw.status) as FriendStatus,
      capCny: Number(raw.cap_cny) < 0 ? null : Number(raw.cap_cny),
      capTurns: raw.cap_turns === null || raw.cap_turns === undefined ? null : Number(raw.cap_turns),
      lastTurns: Number(raw.last_turns ?? 0),
      port: Number(raw.port),
      createdAt: Number(raw.created_at),
      lastSeenAt: raw.last_seen_at === null ? null : Number(raw.last_seen_at),
      lastSpentCny: Number(raw.last_spent_cny),
    }
  }

  listFriends(): FriendRow[] {
    return (this.db.prepare(`SELECT * FROM friends WHERE status != 'revoked' ORDER BY created_at`).all() as Record<string, unknown>[])
      .map((raw) => this.row(raw))
  }

  getFriend(id: string): FriendRow | undefined {
    const raw = this.db.prepare('SELECT * FROM friends WHERE id = ?').get(id) as Record<string, unknown> | undefined
    return raw === undefined ? undefined : this.row(raw)
  }

  /** 名额占用：待接受 / 正常 / 停用都占（停用保留数据）。 */
  seatCount(): number {
    return Number((this.db.prepare(`SELECT COUNT(*) AS n FROM friends WHERE status != 'revoked'`).get() as { n: number }).n)
  }

  private nextPort(basePort: number): number {
    const used = new Set((this.db.prepare('SELECT port FROM friends').all() as Array<{ port: number }>).map((r) => Number(r.port)))
    let port = basePort
    while (used.has(port)) port += 1
    return port
  }

  /** 新建朋友 + 一次性邀请链接 token（明文只返回这一次）。 */
  createInvite(label: string, limits: FriendLimitsInput, basePort: number): { friend: FriendRow; token: string } {
    const token = newToken()
    const id = randomUUID()
    const now = this.now()
    this.db.prepare(`INSERT INTO friends (id, label, status, cap_cny, cap_turns, port, created_at) VALUES (?, ?, 'invited', ?, ?, ?, ?)`)
      .run(id, label, limits.capCny ?? -1, limits.capTurns, this.nextPort(basePort), now)
    this.db.prepare('INSERT INTO invites (token_hash, friend_id, expires_at) VALUES (?, ?, ?)').run(sha256(token), id, now + INVITE_TTL_MS)
    return { friend: this.getFriend(id)!, token }
  }

  /** 重发：作废该朋友全部旧邀请，签一条新的（已注册的朋友 = 重设密码）。 */
  reissueInvite(friendId: string): string {
    const token = newToken()
    const now = this.now()
    this.db.prepare('UPDATE invites SET revoked_at = ? WHERE friend_id = ? AND used_at IS NULL AND revoked_at IS NULL').run(now, friendId)
    this.db.prepare('INSERT INTO invites (token_hash, friend_id, expires_at) VALUES (?, ?, ?)').run(sha256(token), friendId, now + INVITE_TTL_MS)
    return token
  }

  /** 邀请是否有效：返回朋友；用过 / 过期 / 撤回 / 朋友已撤回或停用 → undefined。 */
  inviteFriend(token: string): FriendRow | undefined {
    const invite = this.db.prepare('SELECT * FROM invites WHERE token_hash = ?').get(sha256(token)) as Record<string, unknown> | undefined
    if (invite === undefined || invite.used_at !== null || invite.revoked_at !== null) return undefined
    if (Number(invite.expires_at) <= this.now()) return undefined
    const friend = this.getFriend(String(invite.friend_id))
    if (friend === undefined || friend.status === 'revoked' || friend.status === 'disabled') return undefined
    return friend
  }

  usernameTaken(username: string, exceptFriendId: string): boolean {
    if (this.ownerAccount()?.username === username) return true
    const raw = this.db.prepare('SELECT id FROM friends WHERE username = ?').get(username) as { id: string } | undefined
    return raw !== undefined && raw.id !== exceptFriendId
  }

  /** 接受邀请：设用户名（已注册的朋友保持原用户名）与密码，邀请作废，状态转 active（单事务，并发重复提交只成功一次）。 */
  acceptInvite(token: string, username: string, passwordHash: string): FriendRow | undefined {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const friend = this.inviteFriend(token)
      if (friend === undefined) {
        this.db.exec('ROLLBACK')
        return undefined
      }
      const now = this.now()
      this.db.prepare(`UPDATE friends SET username = COALESCE(username, ?), password_hash = ?, status = 'active', failed_count = 0, locked_until = NULL WHERE id = ?`)
        .run(username, passwordHash, friend.id)
      this.db.prepare('UPDATE invites SET used_at = ? WHERE token_hash = ?').run(now, sha256(token))
      this.db.prepare('DELETE FROM sessions WHERE friend_id = ?').run(friend.id)
      this.db.exec('COMMIT')
      return this.getFriend(friend.id)
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** 删除朋友：不再占名额、释放用户名、清密码与登录态（数据目录由网关移入待清理区）。 */
  markDeleted(friendId: string): void {
    this.setStatus(friendId, 'revoked')
    this.db.prepare('UPDATE friends SET username = NULL, password_hash = NULL WHERE id = ?').run(friendId)
  }

  credentials(username: string): { friend: FriendRow; passwordHash: string | null; lockedUntil: number | null } | undefined {
    const raw = this.db.prepare('SELECT * FROM friends WHERE username = ?').get(username) as Record<string, unknown> | undefined
    if (raw === undefined) return undefined
    return {
      friend: this.row(raw),
      passwordHash: raw.password_hash === null ? null : String(raw.password_hash),
      lockedUntil: raw.locked_until === null ? null : Number(raw.locked_until),
    }
  }

  /** 记一次失败；满阈值锁定。返回是否已锁定。 */
  recordFailure(friendId: string): boolean {
    const raw = this.db.prepare('SELECT failed_count FROM friends WHERE id = ?').get(friendId) as { failed_count: number } | undefined
    const count = Number(raw?.failed_count ?? 0) + 1
    if (count >= LOCK_THRESHOLD) {
      this.db.prepare('UPDATE friends SET failed_count = 0, locked_until = ? WHERE id = ?').run(this.now() + LOCK_MS, friendId)
      return true
    }
    this.db.prepare('UPDATE friends SET failed_count = ? WHERE id = ?').run(count, friendId)
    return false
  }

  clearFailures(friendId: string): void {
    this.db.prepare('UPDATE friends SET failed_count = 0, locked_until = NULL WHERE id = ?').run(friendId)
  }

  createSession(friendId: string | null): string {
    const token = newToken()
    this.db.prepare('INSERT INTO sessions (token_hash, friend_id, owner, expires_at) VALUES (?, ?, ?, ?)')
      .run(sha256(token), friendId, friendId === null ? 1 : 0, this.now() + SESSION_TTL_MS)
    return token
  }

  /** 登录态解析：主人 → `{ owner: true }`；朋友 → 仅 active 朋友有效。 */
  resolveSession(token: string): { owner: true } | { owner: false; friend: FriendRow } | undefined {
    const raw = this.db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(sha256(token)) as Record<string, unknown> | undefined
    if (raw === undefined || Number(raw.expires_at) <= this.now()) return undefined
    if (Number(raw.owner) === 1) return { owner: true }
    const friend = this.getFriend(String(raw.friend_id))
    if (friend === undefined || friend.status !== 'active') return undefined
    return { owner: false, friend }
  }

  deleteSession(token: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token))
  }

  setStatus(friendId: string, status: FriendStatus): void {
    this.db.prepare('UPDATE friends SET status = ? WHERE id = ?').run(status, friendId)
    if (status !== 'active') this.db.prepare('DELETE FROM sessions WHERE friend_id = ?').run(friendId)
    if (status === 'revoked' || status === 'disabled') {
      this.db.prepare('UPDATE invites SET revoked_at = ? WHERE friend_id = ? AND used_at IS NULL AND revoked_at IS NULL').run(this.now(), friendId)
    }
  }

  setCap(friendId: string, limits: FriendLimitsInput): void {
    this.db.prepare('UPDATE friends SET cap_cny = ?, cap_turns = ? WHERE id = ?').run(limits.capCny ?? -1, limits.capTurns, friendId)
  }

  touch(friendId: string): void {
    this.setLastSeen(friendId, this.now())
  }

  setLastSeen(friendId: string, timestampMs: number): void {
    if (!Number.isFinite(timestampMs) || timestampMs <= 0) return
    this.db.prepare('UPDATE friends SET last_seen_at = MAX(COALESCE(last_seen_at, 0), ?) WHERE id = ?')
      .run(Math.floor(timestampMs), friendId)
  }

  /** 管理员账号（未设置 = undefined）。 */
  ownerAccount(): { username: string; passwordHash: string } | undefined {
    const row = this.db.prepare('SELECT username, password_hash FROM owner_account WHERE id = 1').get() as { username: string; password_hash: string } | undefined
    return row === undefined ? undefined : { username: row.username, passwordHash: row.password_hash }
  }

  /** 首次设管理员账号；已存在或用户名被朋友占用 → false。 */
  createOwner(username: string, passwordHash: string): boolean {
    if (this.ownerAccount() !== undefined || this.usernameTaken(username, '')) return false
    this.db.prepare('INSERT INTO owner_account (id, username, password_hash, created_at) VALUES (1, ?, ?, ?)').run(username, passwordHash, this.now())
    return true
  }

  setOwnerPassword(passwordHash: string): void {
    this.db.prepare('UPDATE owner_account SET password_hash = ? WHERE id = 1').run(passwordHash)
  }

  setFriendPassword(friendId: string, passwordHash: string): void {
    this.db.prepare('UPDATE friends SET password_hash = ? WHERE id = ?').run(passwordHash, friendId)
  }

  /** 删掉某个账号除 keepToken 外的全部登录态（friendId = null 表示管理员）。 */
  deleteOtherSessions(friendId: string | null, keepToken: string): void {
    const keep = sha256(keepToken)
    if (friendId === null) this.db.prepare('DELETE FROM sessions WHERE owner = 1 AND token_hash != ?').run(keep)
    else this.db.prepare('DELETE FROM sessions WHERE friend_id = ? AND token_hash != ?').run(friendId, keep)
  }

  setLastTurns(friendId: string, turns: number): void {
    this.db.prepare('UPDATE friends SET last_turns = ? WHERE id = ?').run(Math.max(0, Math.floor(turns)), friendId)
  }

  setLastSpent(friendId: string, spent: number): void {
    this.db.prepare('UPDATE friends SET last_spent_cny = ? WHERE id = ?').run(spent, friendId)
  }
}
