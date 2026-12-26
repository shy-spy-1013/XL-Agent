import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const dataDir = process.env.FRIENDS_DATA_DIR ?? join(homedir(), 'envs', 'friends')
const db = new DatabaseSync(join(dataDir, 'gateway.db'))
try {
  const removed = db.prepare('DELETE FROM owner_account').run().changes
  db.prepare('DELETE FROM sessions WHERE owner = 1').run()
  process.stdout.write(removed > 0
    ? '已清除管理员账号：打开登录页 →「第一次使用？设置管理员账号」，用旧访问口令重新设置。\n'
    : '还没有设置过管理员账号，无需重设。\n')
} finally {
  db.close()
}
