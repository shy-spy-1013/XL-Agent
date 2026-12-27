import { lstatSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import {
  BackupManager, backupError, resolveSnapshotDir, type RestoreInput, type RestoreResult,
} from '../../../packages/core-services/backup/src/index.ts'
import { SCHEMA_VERSION } from '../../../packages/core-services/persistence/src/index.ts'

// 快照生成时本就不收链接。拒绝被替换的目录或文件，避免校验及归位越出恢复树。
function checkTree(root: string): void {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) checkTree(path)
    else if (!entry.isFile()) throw backupError('RESTORE_UNSAFE_PATH', `快照含链接或特殊文件：${path}`)
  }
}

/** 只恢复到新目录。verify 描述归位前的快照，保留原始清单作为校验凭据。 */
export function restoreXiaolingHome({ backupDir, ...input }: RestoreInput & { backupDir: string }): RestoreResult {
  const { to } = input
  if (lstatSync(to, { throwIfNoEntry: false })) {
    throw backupError('RESTORE_TARGET_EXISTS', `恢复目标已存在：${to}（拒绝覆盖；换一个新目录）`)
  }
  const snapshot = resolveSnapshotDir(backupDir, input.snapshotId)
  checkTree(snapshot.dir)
  const manager = new BackupManager({ backupDir, dbPath: join(to, 'engine.db'), engineSchemaVersion: () => SCHEMA_VERSION })
  const result = manager.restore({ ...input, snapshotId: snapshot.id })

  // 先检查全部目标，避免第二处有冲突时第一处已搬走。旧快照两个目录都可以缺席。
  const moves: Array<{ from: string; dest: string }> = []
  for (const name of ['artifacts', 'attachments']) {
    const from = join(to, 'files', name)
    const dest = join(to, name)
    const source = lstatSync(from, { throwIfNoEntry: false })
    if (!source) continue
    if (!source.isDirectory() || lstatSync(dest, { throwIfNoEntry: false })) {
      throw backupError('RESTORE_PATH_CONFLICT', `无法安全归位 ${name}，请检查恢复目录：${to}`)
    }
    moves.push({ from, dest })
  }
  for (const { from, dest } of moves) renameSync(from, dest)
  return {
    ...result,
    memory_restore_note: '备份恢复按快照生成时刻原样还原个人记忆库；快照之后移出或彻底清除的记忆在旧快照中仍会按当时状态出现，不会自动重放后续删除操作。',
  }
}
