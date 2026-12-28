import { expect, it } from 'vitest'
import { runParseInWorker } from '../../packages/core-services/document-reader/src/worker-runner.ts'

it('实际解析线程独立返回两份同名文档，不混用内容与标识', async () => {
  const outputs = await Promise.all(['first', 'second'].map(attachmentId =>
    runParseInWorker({ attachmentId, name: 'demo.txt', bytes: Buffer.from(attachmentId), timeoutMs: 12_000 })))
  for (const [i, id] of ['first', 'second'].entries()) {
    expect(outputs[i]).toMatchObject({ attachmentId: id, kind: 'text', name: 'demo.txt' })
    expect(outputs[i]!.segments.map(part => part.text).join('')).toBe(id)
  }
}, 15_000)
