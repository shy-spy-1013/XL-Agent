import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { PageReferences } from './ax-snapshot.ts'
import { ACCESS_WALL_MESSAGE, AssistantBrowserError, BROWSER_ACTIONS, isAccessWall,
  type BrowserInput, type BrowserScreenshotResult, type BrowserSnapshotView } from './contract.ts'
import { acquireMachineLock, type MachineLockOptions } from './machine-lock.ts'
import { assertSafeBrowserUrl, startBrowserProxy } from './ssrf.ts'

export interface AssistantBrowserServiceOptions extends MachineLockOptions {
  backend?: Pick<typeof chromium, 'launch'>
  idleTimeoutMs?: number
  maxActionsPerSession?: number
  allowTestHosts?: boolean
}
type Operation = { signal?: AbortSignal }
type Session = { blocked?: boolean; page: Page; refs: PageReferences; close: () => Promise<void>; steps: number }
type Owner = {
  controller: AbortController
  session?: Session
  idle?: NodeJS.Timeout
  done: Promise<void>
}
const args = ['--disable-gpu', '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', '--disable-sync', '--disable-extensions', '--mute-audio',
  '--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp']
const viewport = { width: 1280, height: 800 }

export class AssistantBrowserService {
  private readonly options: AssistantBrowserServiceOptions
  private readonly owners = new Map<string, Owner>()
  private readonly fetches = new Map<string, string>()
  private readonly closing = new Map<string, Promise<void>>()
  private disposed = false

  constructor(options: AssistantBrowserServiceOptions = {}) { this.options = options }

  private async launch(signal: AbortSignal): Promise<Session> {
    const release = await acquireMachineLock({ ...this.options, signal })
    let proxy: Awaited<ReturnType<typeof startBrowserProxy>> | undefined
    let browser: Browser | undefined
    let context: BrowserContext | undefined
    let closing: Promise<void> | undefined
    const close = () => closing ??= (async () => {
      try {
        await context?.close().catch(() => undefined)
        await browser?.close()
      } finally {
        proxy?.close()
        await release()
      }
    })()
    try {
      signal.throwIfAborted()
      proxy = await startBrowserProxy(this.options)
      browser = await (this.options.backend ?? chromium).launch({
        headless: true, args, timeout: 15_000, proxy: { server: proxy.server, bypass: '<-loopback>' },
      })
      signal.throwIfAborted()
      context = await browser.newContext({
        viewport, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', acceptDownloads: false,
        permissions: [], serviceWorkers: 'block',
      })
      context.setDefaultTimeout(10_000)
      const policy = this.options
      await context.route('**/*', async route => {
        const request = route.request()
        try {
          if (!['GET', 'HEAD'].includes(request.method()) ||
              ['media', 'font', 'websocket', 'eventsource'].includes(request.resourceType())) {
            return await route.abort()
          }
          await assertSafeBrowserUrl(request.url(), policy)
          await route.continue()
        } catch { await route.abort().catch(() => undefined) }
      })
      await context.routeWebSocket('**/*', socket => socket.close())
      context.on('dialog', dialog => { void dialog.dismiss().catch(() => undefined) })
      const page = await context.newPage()
      context.on('page', extra => { if (extra !== page) void extra.close().catch(() => undefined) })
      page.on('filechooser', chooser => { void chooser.setFiles([]).catch(() => undefined) })
      page.on('download', download => { void download.cancel().catch(() => undefined) })
      return { page, refs: new PageReferences(), close, steps: 0 }
    } catch (error) {
      await close()
      throw error
    }
  }

  async fetchReadablePage(url: string, options: Operation & { ownerKey?: string } = {}) {
    // 本轮已有交互窗口占槽时，等待自己的锁不会有进展。
    if (options.ownerKey && this.owners.has(options.ownerKey)) throw new AssistantBrowserError('请先结束当前浏览。')
    const signal = AbortSignal.any([AbortSignal.timeout(14_000), ...(options.signal ? [options.signal] : [])])
    const key = 'fetch:' + crypto.randomUUID()
    if (options.ownerKey) this.fetches.set(key, options.ownerKey)
    try {
      return await this.run(key, signal, url, async ({ page }) => {
        if (!await this.navigate(page, url)) return { html: '', url: page.url(), blocked: true }
        const view = await page.evaluate(() => ({
          title: document.title.slice(0, 240),
          content: document.body?.innerText.slice(0, 2000) ?? '',
          html: document.documentElement.outerHTML.slice(0, 2 * 1024 * 1024),
        }))
        return { html: view.html, url: page.url(), blocked: isAccessWall(view) }
      })
    } finally {
      this.fetches.delete(key)
      await this.closeOwnerSessions(key)
    }
  }

  private async navigate(page: Page, url: string) {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded' })
    await assertSafeBrowserUrl(page.url(), this.options)
    if (response && [401, 403, 429].includes(response.status())) return false
    if (!response?.ok()) throw new AssistantBrowserError('网页暂时无法打开。')
    await page.waitForLoadState('networkidle', { timeout: 1600 }).catch(() => undefined)
    return true
  }

  async executeAction(ownerKey: string, input: BrowserInput, options: Operation = {}): Promise<BrowserSnapshotView | BrowserScreenshotResult> {
    if (!BROWSER_ACTIONS.includes(input.action)) throw new AssistantBrowserError('未知的浏览操作。')
    if (input.action === 'close') {
      await this.closeOwnerSessions(ownerKey)
      return { url: '', title: '', content: '浏览已结束。', elements: [], blocked: false }
    }
    if (input.action !== 'open' && !this.owners.has(ownerKey)) throw new AssistantBrowserError('浏览会话已结束，请重新打开网址。')
    const target = input.action === 'open' ? input.url ?? '' : undefined
    return this.run(ownerKey, options.signal, target, async session => {
      const { page, refs } = session
      if (++session.steps > (this.options.maxActionsPerSession ?? 16)) {
        throw new AssistantBrowserError('已达到本次浏览步数上限，请整理现有结果。')
      }
      if (input.action === 'open') {
        session.blocked = !await this.navigate(page, new URL(input.url!).href)
        if (session.blocked) {
          return { url: page.url(), title: '', content: ACCESS_WALL_MESSAGE, blocked: true, elements: [] }
        }
      } else {
        await assertSafeBrowserUrl(page.url(), this.options)
        const current = await page.evaluate(() => ({ title: document.title, content: document.body?.innerText.slice(0, 2000) ?? '' }))
        if (session.blocked) return { url: page.url(), title: '', content: ACCESS_WALL_MESSAGE, blocked: true, elements: [] }
        if (isAccessWall(current)) return refs.snapshot(page)
        switch (input.action) {
          case 'click': case 'type':
            await refs.interact(input, this.options)
            await page.waitForLoadState('domcontentloaded')
            break
          case 'scroll':
            await page.evaluate(up => window.scrollBy(0, (up ? -1 : 1) * innerHeight * 0.85), input.direction === 'up')
            break
          case 'back': await page.goBack({ waitUntil: 'domcontentloaded' }); break
          case 'screenshot': {
            const height = input.fullPage ? await page.evaluate(() => Math.min(3200, Math.max(innerHeight, document.documentElement.scrollHeight))) : viewport.height
            const bytes = await page.screenshot({ type: 'jpeg', quality: 80, animations: 'disabled',
              ...(input.fullPage ? { fullPage: true, clip: { x: 0, y: 0, width: viewport.width, height } } : {}) })
            if (bytes.length > 1_200_000) throw new AssistantBrowserError('截图太大，请只截当前画面。')
            return { title: (input.title || await page.title()).slice(0, 240), url: page.url(),
              capturedAt: new Date().toISOString(), dataUrl: 'data:image/jpeg;base64,' + bytes.toString('base64'),
              width: viewport.width, height }
          }
        }
      }
      await assertSafeBrowserUrl(page.url(), this.options)
      return refs.snapshot(page)
    })
  }

  // 同一主人串行，结束时先摘除会话并中止排队，再等待正在执行的操作退出。
  private run<T>(key: string, external: AbortSignal | undefined, target: string | undefined, work: (session: Session) => Promise<T>): Promise<T> {
    if (this.disposed) throw new AssistantBrowserError('浏览器服务已关闭。')
    const owner: Owner = this.owners.get(key) ?? { controller: new AbortController(), done: Promise.resolve() }
    this.owners.set(key, owner)
    clearTimeout(owner.idle)
    const signal = AbortSignal.any([owner.controller.signal, ...(external ? [external] : [])])
    const task = owner.done.then(async () => {
      const abort = () => { void owner.session?.close().catch(() => undefined) }
      signal.addEventListener('abort', abort, { once: true })
      try {
        signal.throwIfAborted()
        if (target !== undefined) await assertSafeBrowserUrl(target, this.options)
        signal.throwIfAborted()
        owner.session ??= await this.launch(signal)
        signal.throwIfAborted()
        const result = await work(owner.session)
        signal.throwIfAborted()
        return result
      } catch (error) {
        const cancelled = signal.aborted
        if (!owner.session?.steps || signal.aborted || !(error instanceof AssistantBrowserError) || owner.session.page.url() === 'about:blank') {
          await owner.session?.close()
          owner.session = undefined
          if (this.owners.get(key) === owner) this.owners.delete(key)
          owner.controller.abort()
        }
        if (error instanceof AssistantBrowserError) throw error
        throw new AssistantBrowserError(cancelled ? '浏览已中止。' : '网页未能打开或操作超时，请稍后再试。')
      } finally {
        signal.removeEventListener('abort', abort)
        if (owner.done === done && this.owners.get(key) === owner) {
          owner.idle = setTimeout(() => { void this.closeOwnerSessions(key).catch(() => undefined) }, this.options.idleTimeoutMs ?? 90_000)
          owner.idle.unref()
        }
      }
    })
    const done = task.then(() => undefined, () => undefined)
    owner.done = done
    return task
  }

  async closeOwnerSessions(key: string) {
    const pending = [...this.fetches].filter(([, owner]) => owner === key)
    await Promise.all([this.closeOne(key), ...pending.map(([fetchKey]) => this.closeOne(fetchKey))])
  }

  private async closeOne(key: string) {
    const owner = this.owners.get(key)
    if (!owner) return this.closing.get(key)
    this.owners.delete(key)
    clearTimeout(owner.idle)
    owner.controller.abort()
    const closing = owner.done.then(() => owner.session?.close())
    this.closing.set(key, closing)
    try { await closing } finally {
      if (this.closing.get(key) === closing) this.closing.delete(key)
    }
  }

  async dispose() {
    this.disposed = true
    await Promise.all([...this.closing.values(), ...[...this.owners.keys()].map(key => this.closeOwnerSessions(key))])
  }
}
