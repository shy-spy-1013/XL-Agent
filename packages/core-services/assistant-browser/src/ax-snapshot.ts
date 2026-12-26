import type { ElementHandle, Page } from 'playwright-core'
import { SESSION_FILE_HTML_PREVIEW_MAX_CHARS } from '../../session-files/src/contract.ts'
import {
  ACCESS_WALL_MESSAGE, AssistantBrowserError, escapeHtml, isAccessWall, isHighRiskButton, isSensitiveInput,
  type BrowserInput, type BrowserScreenshotResult, type BrowserSnapshotView,
} from './contract.ts'
import { assertSafeBrowserUrl } from './ssrf.ts'

const selector = [
  'a[href]', 'button', 'input', 'textarea', 'select',
  ...['button', 'link', 'tab', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'menuitem', 'option']
    .map(role => '[role="' + role + '"]'),
].join(',')

export class PageReferences {
  private next = 1
  private readonly handles = new Map<string, ElementHandle<HTMLElement>>()

  async snapshot(page: Page): Promise<BrowserSnapshotView> {
    await Promise.all([...this.handles.values()].map(handle => handle.dispose()))
    this.handles.clear()
    // 编号不复用，操作绑定原节点，防止页面刷新后旧编号误指其他按钮。
    const nodes = await page.evaluateHandle(({ selector, start }) => {
      for (const el of document.querySelectorAll('[data-xl-ref]')) el.removeAttribute('data-xl-ref')
      const result: Record<string, HTMLElement> = {}
      let count = 0
      for (const el of document.querySelectorAll<HTMLElement>(selector)) {
        if (el.matches(':disabled') || el.closest('[hidden],[inert],[aria-hidden=true],[aria-disabled=true]')) continue
        const rect = el.getBoundingClientRect()
        if (!rect.width || !rect.height || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
        const ref = 'e' + (start + count++)
        el.dataset.xlRef = ref
        result[ref] = el
        if (count === 80) break
      }
      return result
    }, { selector, start: this.next })
    try {
      const view = await nodes.evaluate(items => ({
        title: document.title.trim().slice(0, 240),
        content: (document.body?.innerText ?? '').replace(/[\t ]+/gu, ' ').replace(/\n{3,}/gu, '\n\n').trim().slice(0, 6000),
        elements: Object.entries(items).map(([ref, el]) => ({
          ref, role: (el.getAttribute('role') || el.localName).slice(0, 30),
          name: (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder')
            || el.getAttribute('title') || el.getAttribute('name') || el.getAttribute('type') || '')
            .trim().replace(/\s+/gu, ' ').slice(0, 120),
        })),
      }))
      const url = page.url()
      if (isAccessWall(view)) return { ...view, url, content: ACCESS_WALL_MESSAGE, blocked: true, elements: [] }
      for (const [ref, handle] of await nodes.getProperties()) {
        this.handles.set(ref, handle.asElement() as ElementHandle<HTMLElement>)
      }
      this.next += view.elements.length
      return { ...view, url, blocked: false }
    } finally { await nodes.dispose() }
  }

  async interact(input: BrowserInput, policy: { allowTestHosts?: boolean }) {
    const handle = this.handles.get(input.ref ?? '')
    const stale = new AssistantBrowserError('网页元素已失效，请重新获取页面再操作。')
    if (!handle) throw stale
    const info = await handle.evaluate(el => {
      const labels = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/u)
        .map(id => document.getElementById(id)?.textContent).join(' ') + ' ' +
        [...((el as HTMLInputElement).labels ?? [])].map(label => label.textContent).join(' ')
      const attributes = ['type', 'name', 'autocomplete', 'aria-label', 'placeholder', 'title', 'id']
        .map(key => el.getAttribute(key)).join(' ')
      const link = el.closest('a')
      const form = el.closest('form')
      const button = form?.querySelector('button:not([type]),button[type=submit],input[type=submit]')
      return {
        ref: el.isConnected && !el.matches(':disabled') && !el.closest('[aria-disabled=true],[aria-hidden=true]') && el.dataset.xlRef,
        name: [el.innerText, el.getAttribute('value'), el.getAttribute('aria-label'), el.title, labels,
          el.querySelector('img')?.alt, el.getAttribute('alt')].join(' '),
        attributes: attributes + ' ' + labels,
        submit: [button?.textContent, button?.getAttribute('aria-label'), button?.getAttribute('value')].join(' '),
        href: link?.href, download: link?.hasAttribute('download'), file: el.matches('input[type=file]'),
        search: el.matches('input[type=search],[role=searchbox]') || Boolean(el.closest('[role=search]'))
          || /(?:^|\s)(?:q|s|kw|wd|query|keyword|keywords)(?:\s|$)|search|搜索|查询|检索|搜一搜|关键字|关键词/iu.test(attributes + ' ' + labels),
      }
    }).catch(() => undefined)
    if (!info || info.ref !== input.ref) throw stale
    if (info.file || info.download) throw new AssistantBrowserError('浏览时禁止上传或下载文件。')
    if (isSensitiveInput(info.attributes)) throw new AssistantBrowserError('禁止操作密码、验证码或银行卡等敏感输入框。')
    if (isHighRiskButton(info.name) || (input.pressEnter && isHighRiskButton(info.submit))) {
      throw new AssistantBrowserError('涉及支付、下单或删除账号，请用户亲自操作。')
    }
    if (input.action === 'click') {
      if (info.href) await assertSafeBrowserUrl(info.href, policy)
      await handle.click()
    } else {
      if (!info.search || !input.text?.trim() || input.text.length > 500) throw new AssistantBrowserError('请在搜索框输入简短搜索词。')
      await handle.fill(input.text)
      if (input.pressEnter) await handle.press('Enter')
    }
  }
}

export function buildScreenshotViewerHtml(input: BrowserScreenshotResult): string {
  const { dataUrl, width, height } = input
  if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/u.test(dataUrl) ||
      ![width, height].every(n => Number.isSafeInteger(n) && n > 0)) throw new AssistantBrowserError('截图格式无效。')
  const title = escapeHtml(input.title || '网页截图')
  const captured = new Date(input.capturedAt)
  const time = Number.isFinite(captured.getTime()) ? captured.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) + ' 北京时间' : input.capturedAt
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>*{box-sizing:border-box}body{margin:0;background:#f1f5f9;color:#1e293b;font:14px/1.5 system-ui}
header{padding:14px;background:white;overflow-wrap:anywhere}strong,small{display:block}small{color:#475569}
input{margin:12px 6px 12px 14px}label{cursor:pointer}main{overflow:auto}img{display:block;width:100%;height:auto}
input:checked~main img{width:${width}px}</style></head><body>
<header><strong>${title}</strong><small>${escapeHtml(input.url)}</small><small>${escapeHtml(time)} · ${width} × ${height}</small></header>
<input type="checkbox" id="size"><label for="size">原尺寸（取消后自适应）</label>
<main><img alt="网页截图" src="${dataUrl}"></main></body></html>`
  if (html.length > SESSION_FILE_HTML_PREVIEW_MAX_CHARS) throw new AssistantBrowserError('截图太大，请只截当前画面。')
  return html
}
