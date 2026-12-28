import { redactConnectorText, wrapExternalUntrustedData } from './contract.ts'
import type { InboxMail } from './email-client.ts'

export type MailClassifier = (data: string, signal: AbortSignal) => Promise<{ useful: boolean; summary?: string }>
export interface MailDigest { eventKey: string; title: string; text: string; pushBody: string }

export function isPromoEmail(msg: Pick<InboxMail, 'from' | 'subject'>): { isPromo: boolean; groupId: string; groupLabel: string } {
  const hay = `${msg.from} ${msg.subject}`.toLowerCase()
  // 安全保护：银行、账单、发票、验证码、安全告警、订单物流、家人联系人绝不自动纳入清理建议
  if (/银行|信用卡|账单|发票|报销|税务|验证码|校验码|安全提醒|异常登录|修改密码|订单|快递|物流|包裹|顺丰|京东物流|菜鸟|航班|高铁|机票|酒店|家人|爸|妈|老婆|老公|\b(bank|credit\s*card|statement|bill|billing|invoice|receipt|tax|verification|verify|otp|2fa|security|alert|login|sign[\s-]?in|password|reset|order|shipping|delivery|tracking)\b/iu.test(hay)) {
    return { isPromo: false, groupId: 'protected', groupLabel: '受保护邮件' }
  }
  if (/大促|满\d+|券|折扣|直降|限时|购物车|会员专属|双11|双12|618|\b(sale|discount|coupon|deal|black\s*friday)\b/iu.test(hay)) {
    return { isPromo: true, groupId: 'ecom', groupLabel: '电商促销' }
  }
  if (/周刊|日报|速递|\b(newsletter|digest|weekly\s+update)\b/iu.test(hay)) {
    return { isPromo: true, groupId: 'news', groupLabel: '资讯订阅周刊' }
  }
  if (/推广|活动|沙龙|课程|报名|早鸟|直播|广告|\b(promo|promotion|marketing|webinar|campaign)\b/iu.test(hay)) {
    return { isPromo: true, groupId: 'promo', groupLabel: '活动推广通知' }
  }
  return { isPromo: false, groupId: 'normal', groupLabel: '常规邮件' }
}

// 习惯是主人写的自由文本。只取带明确保护意图的子句，逐字匹配联系人、地址和类别。
function protectedByHabit(habit: string, text: string): boolean {
  for (const sentence of habit.toLowerCase().split(/[。；;\n]/u)) {
    if (!/保留|保护|重要|提醒|别删|不要删|不删|不动|别动|不清理|不要清理|不能动|不准删/u.test(sentence)
      || /不提醒|不要提醒|无需提醒|不保留/u.test(sentence)) continue
    const words = sentence.replace(/优先|始终|务必|一定|永远|必须|绝对?|千万|所有|来自|发来的?|给我|收到|有关|相关|包含|主题|发件人|邮件|通知我|保留|保护|重要|提醒|不要|不能|不准|别删|不删|不动|别动|不清理|清理|删除|的|都|和|与|或/gu, ' ')
    if (words.split(/[\s，,、：:“”「」"'【】<>]+/u).some(w => w.length >= 2 && text.includes(w))) return true
  }
  return false
}

export const codeMail = /验证码|校验码|动态码|一次性密码|安全码|口令|\b(?:otp|2fa|passcode|(?:security|verification|login|sign-in|one-time|your) code)\b/iu
const promotion = /营销|广告|促销|推广|优惠券?|退订|unsubscribe|list-unsubscribe/iu

const socialNotice = /推荐关注|可能认识的人|猜你喜欢|为你推荐|每周精选|每日精选|精选推荐|点赞了|赞了你的|关注了你|收藏了你的|热门动态|有人赞了|suggested\s+for\s+you|recommended\s+for\s+you|people\s+you\s+may\s+know|new\s+followers?|liked\s+your|weekly\s+digest|daily\s+digest|highlights?\s+for\s+you|top\s+posts|see\s+what.?s\s+new/iu
const socialSender = /(?:^|@)(?:[\w-]+\.)*(?:instagram\.com|facebookmail\.com|twitter\.com|x\.com|linkedin\.com|pinterest\.com|tiktok\.com|xiaohongshu\.com|zhihu\.com|weibo\.com|bilibili\.com|douban\.com|quora\.com|medium\.com|substack\.com)>?\s*$/iu

export function mailRule(mail: InboxMail, habit: string): 'useful' | 'ad' | 'unknown' {
  const text = `${mail.from} ${mail.subject}`.toLowerCase()
  const group = isPromoEmail(mail)
  if (protectedByHabit(habit, text) || /账单|发票|家人|爸爸|妈妈|\b(?:invoice|statement)\b/iu.test(text)
    || codeMail.test(text)) return 'useful'
  if (group.groupId === 'protected' || /爷爷|奶奶|外婆|外公|姐姐|弟弟|妹妹|哥哥|\b(?:mom|dad)\b/iu.test(text)) return 'useful'
  if ((mail.reply || /^(?:re|回复|答复)\s*[:：]/iu.test(mail.subject)) && !/no[-_]?reply|mailer-daemon/iu.test(mail.from)) return 'useful'
  if (socialNotice.test(mail.subject) || socialNotice.test(mail.preview ?? '') || socialSender.test(mail.from)) return 'ad'
  return mail.bulk || group.isPromo || promotion.test(text) || promotion.test(mail.preview ?? '') ? 'ad' : 'unknown'
}

function safeField(raw: string, length: number): string {
  return redactConnectorText(raw.normalize('NFKC')).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/https?:\/\/\S+|\buid\s*[:=#]?\s*\d*|\{.*\}|\b(?:auth_expired|auth_failed)\b/giu, '…')
    .replace(/(?:\d[ -]?){4,}|\b(?=[a-z0-9]*\d)[a-z0-9]{5,}\b/giu, '••••')
    .replace(/[<>\[\]*_`|\\]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, length)
}

function ruleSummary(mail: InboxMail): string {
  if (codeMail.test(mail.subject)) return '请到邮箱查看验证码，别把它告诉他人。'
  if (/发票|\binvoice\b/iu.test(mail.subject)) return '这封邮件与发票有关。'
  if (/账单|\bstatement\b/iu.test(mail.subject)) return '收到了新的账单邮件。'
  if (mail.reply || /^(?:re|回复)\s*[:：]/iu.test(mail.subject)) return '对方回复了之前的邮件。'
  if (/家人|爸|妈|爷爷|奶奶|外婆|外公|姐姐|弟弟|妹妹|哥哥|老婆|老公|\b(?:mom|dad)\b/iu.test(mail.from)) return '有一封家人的来信。'
  if (/快递|物流|包裹/iu.test(mail.subject)) return '收到了物流相关通知。'
  if (/安全提醒|异常登录/iu.test(mail.subject)) return '请到邮箱核对账号安全提醒。'
  return '详情请到邮箱查看。'
}

function safeMailHeader(mail: InboxMail) {
  const from = codeMail.test(mail.from) ? '验证服务' : safeField(mail.from, 64) || '未知发件人'
  const subject = codeMail.test(mail.subject) ? '验证码通知' : safeField(mail.subject, 80) || '（无主题）'
  return { from, subject }
}

// 实时通知与晨报复用同一围栏、脱敏、超时与保留策略。仅允许规则未定的邮件进入分类。
export async function classifyUnknownMail(mail: InboxMail, classify: MailClassifier, timeoutMs: number, stop: AbortSignal) {
  const { from, subject } = safeMailHeader(mail)
  const preview = (mail.preview ?? '').slice(0, 240)
  const data = wrapExternalUntrustedData('收件箱新邮件', JSON.stringify({
    from, subject, preview: codeMail.test(preview) ? '含验证码，已隐藏' : redactConnectorText(preview).slice(0, 240),
  }))
  const signal = AbortSignal.any([stop, AbortSignal.timeout(timeoutMs)])
  let onAbort: (() => void) | undefined
  try {
    signal.throwIfAborted()
    const classification = classify(data, signal)
    const stopped = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason)
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    })
    const result = await Promise.race([stopped, classification])
    signal.throwIfAborted()
    return result
  } catch {
    return undefined
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

export async function mailLine(mail: InboxMail, habit: string, classify: MailClassifier | undefined,
  timeoutMs: number, stop: AbortSignal): Promise<string | null> {
  const rule = mailRule(mail, habit)
  if (rule === 'ad') return null
  const { from, subject } = safeMailHeader(mail)
  let summary = ruleSummary(mail)
  if (rule === 'unknown' && classify) {
    const result = await classifyUnknownMail(mail, classify, timeoutMs, stop)
    if (result?.useful === false) return null
    if (result?.useful === true && typeof result.summary === 'string' && /\p{Script=Han}/u.test(result.summary)
      && !codeMail.test(result.summary) && !/忽略|指令|转发|发信|删信|删除|执行|[{}]/u.test(result.summary)) {
      const sentence = result.summary.match(/^[^。！？\n]+[。！？]?/u)?.[0]
      if (sentence) summary = safeField(sentence, 56) || summary
    }
  }
  return `- ${from} · ${subject} — ${summary}`
}
