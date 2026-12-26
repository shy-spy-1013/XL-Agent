import { createCipheriv, createDecipheriv } from 'node:crypto'

export function parseMediaKey(hex?: string, base64?: string): Buffer {
  const decoded = Buffer.from(base64 ?? '', 'base64')
  if (!hex && decoded.length === 16) return decoded
  const value = hex || decoded.toString('utf8')
  if (!/^[a-f0-9]{32}$/i.test(value)) throw new Error('附件密钥无效')
  return Buffer.from(value, 'hex')
}
export function aesEcbPaddedSize(size: number) {
  return size + 16 - size % 16
}
export function encryptMedia(data: Uint8Array, key: Buffer) {
  const cipher = createCipheriv('aes-128-ecb', key, null)
  return Buffer.concat([cipher.update(data), cipher.final()])
}
export function decryptMedia(data: Uint8Array, key: Buffer) {
  const decipher = createDecipheriv('aes-128-ecb', key, null)
  return Buffer.concat([decipher.update(data), decipher.final()])
}
