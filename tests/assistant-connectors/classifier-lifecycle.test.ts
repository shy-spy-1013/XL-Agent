import { getEventListeners } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { classifyUnknownMail, mailLine, type MailClassifier } from '../../packages/core-services/assistant-connectors/src/mail-notices.ts'

const mail = { uid: 1, from: '示例', subject: '新材料' }
afterEach(() => { vi.restoreAllMocks() })

describe('邮件分类的取消与回退', () => {
  it('已停止时不发出分类请求', async () => {
    const classify = vi.fn()
    expect(await classifyUnknownMail(mail, classify, 3000, AbortSignal.abort())).toBeUndefined()
    expect(classify).not.toHaveBeenCalled()
  })

  it('分类器在入口同步触发取消时仍能退出，不采纳迟到的过滤意见', async () => {
    const stop = new AbortController()
    let finish!: (result: { useful: boolean }) => void
    const classify: MailClassifier = () => {
      stop.abort()
      return new Promise(resolve => { finish = resolve })
    }
    let settled = false
    const line = mailLine(mail, '', classify, 3000, stop.signal).finally(() => { settled = true })
    await new Promise<void>(resolve => setImmediate(resolve))
    const early = settled
    finish({ useful: false })
    expect(await line).toContain(mail.subject)
    expect(early).toBe(true)
  })

  it.each([true, false])('分类结束后清理中止监听 · 成功=%s', async success => {
    let used!: AbortSignal
    const classify: MailClassifier = async (_, signal) => {
      used = signal
      if (!success) throw new Error('暂不可用')
      return { useful: true }
    }
    const result = await classifyUnknownMail(mail, classify, 5000, new AbortController().signal)
    expect(result).toEqual(success ? { useful: true } : undefined)
    expect(getEventListeners(used, 'abort')).toHaveLength(0)
  })

  it('超时回退保留原邮件，不允许迟到意见覆盖', async () => {
    const timer = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(timer.signal)
    const line = mailLine(mail, '', () => new Promise(() => {}), 1000, new AbortController().signal)
    timer.abort()
    expect(await line).toContain(mail.subject)
  })
})
