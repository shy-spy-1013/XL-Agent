import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { generateVAPIDKeys } from 'web-push'

export interface VapidKeyPair {
  readonly publicKey: string
  readonly privateKey: string
  readonly subject: string
}

export const DEFAULT_VAPID_SUBJECT = 'mailto:xiaoling@example.com'

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

/**
 * 首次启动自动生成并持久化 VAPID 公私钥（`0600` 权限）。
 * 私钥只留在服务器本机文件与内存中，绝不进日志、API 响应或前端 DOM。
 */
export function loadOrCreateVapidKeys(filePath: string, subject?: string): VapidKeyPair {
  const normalizedSubject = subject?.trim() || DEFAULT_VAPID_SUBJECT
  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as {
        publicKey?: unknown
        privateKey?: unknown
        subject?: unknown
      }
      if (isNonEmptyString(parsed.publicKey) && isNonEmptyString(parsed.privateKey)) {
        try {
          chmodSync(filePath, 0o600)
        } catch {
          // Windows 或特殊文件系统忽略 chmod 错误
        }
        return {
          publicKey: parsed.publicKey.trim(),
          privateKey: parsed.privateKey.trim(),
          // 显式配置也适用于已有密钥，不轮换密钥或覆盖磁盘上的联系方式。
          subject: subject?.trim() || (isNonEmptyString(parsed.subject) ? parsed.subject.trim() : DEFAULT_VAPID_SUBJECT),
        }
      }
    } catch {
      // 文件损坏时重新生成，避免阻塞启动
    }
  }

  const generated = generateVAPIDKeys()
  const pair: VapidKeyPair = {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    subject: normalizedSubject,
  }
  const parent = dirname(filePath)
  if (!existsSync(parent)) {
    mkdirSync(parent, { recursive: true, mode: 0o700 })
  }
  writeFileSync(filePath, JSON.stringify(pair, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  try {
    chmodSync(filePath, 0o600)
  } catch {
    // 忽略 chmod 失败
  }
  return pair
}
