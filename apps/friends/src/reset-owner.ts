import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/**
 * 管理员忘记密码（只能在服务器上运行）：
 *   node --no-warnings apps/friends/src/reset-owner.ts
 * 清掉管理员账号与其全部登录态 → 登录页重新出现「设置管理员账号」，用旧访问口令重新设置。
 * 朋友账号与所有数据不受影响。
 */
const dataDir = process.env.FRIENDS_DATA_DIR ?? join(homedir(), 'envs', 'friends')
const db = new DatabaseSync(join(dataDir, 'gateway.db'))
try {
  let removed: number | bigint
  db.exec('BEGIN IMMEDIATE')
  try {
    removed = db.prepare('DELETE FROM owner_account').run().changes
    db.prepare('DELETE FROM sessions WHERE owner = 1').run()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  process.stdout.write(removed > 0
    ? '已清除管理员账号：打开登录页 →「第一次使用？设置管理员账号」，用旧访问口令重新设置。\n'
    : '还没有设置过管理员账号，无需重设。\n')
} finally {
  db.close()
}
