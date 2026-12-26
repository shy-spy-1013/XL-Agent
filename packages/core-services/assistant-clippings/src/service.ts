import { containsSensitiveSecret } from './format.ts'
import { randomBytes } from 'node:crypto'
import type { ClippingInput, ClippingLocation, ClippingSearchOptions } from './contract.ts'
import { ClippingsStore } from './store.ts'

export class AssistantClippingsService {
  private readonly store: ClippingsStore
  private readonly now: () => number
  constructor(options: { dbPath: string; now?: () => number }) {
    this.store = new ClippingsStore(options.dbPath)
    this.now = options.now ?? Date.now
  }

  saveRecord(input: ClippingInput & ClippingLocation, image?: Uint8Array) {
    if (containsSensitiveSecret(input)) throw new Error('含敏感凭证，不能归档。')
    const id = 'clip_' + randomBytes(6).toString('hex')
    this.store.insert({ ...input, id, createdAt: this.now() }, image)
    return this.store.getById(id)!
  }

  search(query = '', options: ClippingSearchOptions = {}) { return this.store.search(query, options) }
  image(id: string) { return this.store.image(id) }
  delete(id: string) { return this.store.delete(id) }
  getById(id: string) { return this.store.getById(id) }
  close() { this.store.close() }
}
