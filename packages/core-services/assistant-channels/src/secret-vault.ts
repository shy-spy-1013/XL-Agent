import { chmodSync, lstatSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { ConnectorSecretVault } from '../../assistant-connectors/src/secret-vault.ts'

export interface ChannelSecrets { botToken: string; contextToken?: string }

/** 共用连接器的原子替换、软链检查和可选 GCM 加密，文件和引用键独立。 */
export class ChannelSecretVault {
  private vault: ConnectorSecretVault
  constructor(directory: string, masterKey?: string | Buffer | null) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    if (!lstatSync(directory).isDirectory()) throw new Error('凭证目录异常')
    chmodSync(directory, 0o700)
    const path = join(directory, 'channel-secrets.json')
    const file = lstatSync(path, { throwIfNoEntry: false })
    if (file) {
      if (!file.isFile() || file.nlink !== 1) throw new Error('凭证文件异常')
      chmodSync(path, 0o600)
    }
    this.vault = new ConnectorSecretVault(path, { masterKey })
  }
  get(id: string): ChannelSecrets | undefined {
    const raw = this.vault.get('weixin:' + id)
    return raw ? JSON.parse(raw) : undefined
  }
  set(id: string, secrets: ChannelSecrets) {
    this.vault.set('weixin:' + id, JSON.stringify(secrets))
  }
  delete(id: string) {
    this.vault.delete('weixin:' + id)
  }
}
