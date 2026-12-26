import { Readability } from '@mozilla/readability'
import { parseHTML } from 'linkedom'

export const BLOCKED_PAGE = '这个网页需要登录、验证或暂时限制访问。请复制正文粘贴发给我，我可以照常帮你提炼和归档。'

type Article = { title: string; content: string; sourceLabel?: string }

export function isAccessWall({ title, content }: Article): boolean {
  const wall = /安全验证|访问验证|访问受限|环境异常|验证后继续|请先完成验证|异常请求|操作频繁|滑动验证|登录后才能|扫码登录后|请完成.{0,8}验证|验证码验证|请输入验证码|拖动滑块|访问过于频繁|请求过于频繁|登录后(?:才)?(?:可|查看|阅读|继续)|请先登录|sign in to continue|verify you are human|just a moment\.\.\.|access denied|captcha/iu
  return wall.test(title) || /^(?:登录|用户登录|login|sign in)(?:$|\s*[-|_])/iu.test(title.trim())
    || (content.length < 2000 && wall.test(content.slice(0, 600)))
}

export function extractWebArticle(html: string, url: URL, fallback: (html: string) => Article): Article {
  const weixin = url.hostname === 'mp.weixin.qq.com'
  const msgTitle = weixin ? /\b(?:var\s+)?msg_title\s*=\s*["']([^"'\r\n]+)["']/iu.exec(html)?.[1] : undefined
  try {
    // DOM 仅在内存解析，不执行脚本、不加载子资源。
    const { document } = parseHTML(html)
    const meta = (name: string) => document.querySelector('meta[property="' + name + '"],meta[name="' + name + '"]')?.getAttribute('content')?.trim()
    const title = meta('og:title') || document.querySelector('title')?.textContent?.trim() || ''
    const sourceLabel = meta('og:site_name')
    for (const node of document.querySelectorAll('script,style,noscript,template,nav,footer,aside')) node.remove()
    const article = weixin && document.querySelector('#js_content')
    if (article) {
      const content = (article as HTMLElement).innerText.trim()
      if (content) return {
        title: document.querySelector('#activity-name, #msg_title')?.textContent?.trim() || meta('msg_title') || msgTitle || title,
        content, sourceLabel: sourceLabel || document.querySelector('#js_name')?.textContent?.trim(),
      }
    }
    const parsed = new Readability(document, { maxElemsToParse: 60000 }).parse()
    if (parsed?.textContent?.trim()) return {
      title: parsed.title || title, sourceLabel: parsed.siteName || sourceLabel,
      content: parsed.content ? fallback(parsed.content).content : parsed.textContent.trim(),
    }
  } catch { /* 非标准 HTML 或提取器不可用 */ }
  return fallback(html)
}
