export const BROWSER_ACTIONS = ['open', 'snapshot', 'click', 'type', 'scroll', 'back', 'screenshot', 'close'] as const
export type BrowserAction = typeof BROWSER_ACTIONS[number]
export interface BrowserInput {
  action: BrowserAction
  url?: string
  ref?: string
  text?: string
  pressEnter?: boolean
  direction?: 'up' | 'down'
  fullPage?: boolean
  title?: string
}
export interface BrowserInteractiveElement { ref: string; role: string; name: string }
export interface BrowserSnapshotView {
  url: string
  title: string
  content: string
  elements: BrowserInteractiveElement[]
  blocked: boolean
}
export interface BrowserScreenshotResult {
  url: string
  title: string
  capturedAt: string
  dataUrl: string
  width: number
  height: number
}

export class AssistantBrowserError extends Error {
  readonly code?: string
  constructor(message: string, code?: string) {
    super(message)
    this.name = 'AssistantBrowserError'
    this.code = code
  }
}

export const ACCESS_WALL_MESSAGE = '网页要求登录或验证，或暂时限制访问，已停止浏览。请用户亲自处理或提供正文。'
export function isAccessWall({ title, content }: Pick<BrowserSnapshotView, 'title' | 'content'>): boolean {
  const wall = /安全验证|访问验证|访问受限|环境异常|验证后继续|请先完成验证|异常请求|操作频繁|滑动验证|登录后才能|扫码登录后|请完成.{0,8}验证|验证码验证|请输入验证码|拖动滑块|访问过于频繁|请求过于频繁|登录后(?:才)?(?:可|查看|阅读|继续)|请先登录|sign in to continue|verify you are human|just a moment\.\.\.|access denied|captcha/iu
  return wall.test(title) || /^(?:登录|用户登录|login|sign in)(?:$|\s*[-|_])/iu.test(title.trim())
    || (content.length < 2000 && wall.test(content.slice(0, 600)))
}

export function isSensitiveInput(value: string): boolean {
  return /password|passcode|cc-number|cc-csc|one-time-code|密码|口令|验证码|银行卡|安全码|cvv|otp/iu.test(value.normalize('NFKC'))
}
export function isHighRiskButton(value: string): boolean {
  return /确认支付|立即支付|去付款|提交订单|确认下单|立即购买|确认转账|注销账[号户]|删除账[号户]|paynow|placeorder|confirmpayment|deleteaccount/iu
    .test(value.normalize('NFKC').replace(/[\s\u200b-\u200f\ufeff]/gu, ''))
}
export function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}
