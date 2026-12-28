/**
 * 中文 / 混合 / 阿拉伯数字金额提取与人民币等值解析（纯确定性，零外部依赖）。
 *
 * 用于评测中核对「2.0 万」「20,000 元」「两万元」「六千八百元」「6,800」「1.8 万 / 一万八」等写法。
 */

export interface MoneyMention {
  readonly raw: string
  readonly yuan: number
  readonly start: number
  readonly end: number
}

const ZH_DIGIT: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  壹: 1,
  二: 2,
  两: 2,
  贰: 2,
  三: 3,
  叁: 3,
  四: 4,
  肆: 4,
  五: 5,
  伍: 5,
  六: 6,
  陆: 6,
  七: 7,
  柒: 7,
  八: 8,
  捌: 8,
  九: 9,
  玖: 9,
}

const ZH_UNIT: Record<string, number> = {
  十: 10,
  拾: 10,
  百: 100,
  佰: 100,
  千: 1_000,
  仟: 1_000,
  万: 10_000,
}

const NON_MONEY_UNIT_LOOKAHEAD =
  /^\s*(?:年|月|日|号|天|层|平米|平方米|㎡|公里|km|分贝|dB|小时|分钟|秒|字|条|张|轮|人|次|个|套|家|款|岁|米|S|s)\b/u

function maskNonMoneySpans(text: string): string {
  const chars = text.split('')
  const maskMatch = (regex: RegExp): void => {
    for (const m of text.matchAll(regex)) {
      if (m.index === undefined) continue
      const start = m.index
      const end = start + m[0].length
      for (let i = start; i < end && i < chars.length; i += 1) {
        chars[i] = ' '
      }
    }
  }
  // 1. ISO 与中文日期（如 2027-01-05、2026年12月12日、3月5日）
  maskMatch(/\d{4}[-/年]\d{1,2}(?:[-/月]\d{1,2}日?)?/gu)
  maskMatch(/\b\d{1,2}\/\d{1,2}\b/gu)
  maskMatch(/\d{1,2}月\d{1,2}[日号]?/gu)
  // 2. 字母编号与型号（CA4102、NN0037-4、ep_11、L6、4S）
  maskMatch(/[A-Za-z_]+\d[\w-]*/gu)
  maskMatch(/\b\d+(?!(?:[wWkK])(?![A-Za-z0-9]))[A-Za-z]+\b/gu)
  return chars.join('')
}

function parsePureChineseInteger(rawCore: string): number | null {
  if (rawCore.length === 0) return null
  if (rawCore.includes('点')) {
    const decimalMatch = /^([零〇一二两三四五六七八九壹贰叁肆伍陆柒捌玖]+)点([零〇一二两三四五六七八九壹贰叁肆伍陆柒捌玖]+)\s*(万|千|仟)$/u.exec(rawCore)
    if (decimalMatch === null) return null
    const intDigits = decimalMatch[1]!
    const fracDigits = decimalMatch[2]!
    const scaleChar = decimalMatch[3]!
    let intVal = 0
    for (const ch of intDigits) {
      const d = ZH_DIGIT[ch]
      if (d === undefined) return null
      intVal = intVal * 10 + d
    }
    let fracStr = ''
    for (const ch of fracDigits) {
      const d = ZH_DIGIT[ch]
      if (d === undefined) return null
      fracStr += String(d)
    }
    const base = Number(`${intVal}.${fracStr}`)
    const mul = scaleChar === '万' ? 10_000 : 1_000
    return Math.round(base * mul)
  }

  let total = 0
  let section = 0
  let number = 0
  let lastExplicitUnit = 0
  let hasDigit = false

  for (const ch of rawCore) {
    const digit = ZH_DIGIT[ch]
    if (digit !== undefined) {
      number = digit
      hasDigit = true
      continue
    }
    const unit = ZH_UNIT[ch]
    if (unit === undefined) return null
    if (unit === 10_000) {
      section = (section + (number === 0 && !hasDigit ? 1 : number)) * 10_000
      total += section
      section = 0
      number = 0
      lastExplicitUnit = 10_000
    } else {
      const val = number === 0 && unit === 10 && !hasDigit ? 1 : number
      section += val * unit
      number = 0
      lastExplicitUnit = unit
    }
    hasDigit = false
  }

  if (number > 0) {
    // 口语省略尾单位：一万八 → 18,000；六千八 → 6,800；三百五 → 350
    if (lastExplicitUnit >= 100 && section === 0 && total > 0 && lastExplicitUnit === 10_000) {
      section += number * 1_000
    } else if (lastExplicitUnit >= 100) {
      section += number * (lastExplicitUnit / 10)
    } else {
      section += number
    }
  }
  const result = total + section
  return result > 0 ? result : null
}

function parseArabicOrMixed(raw: string): { yuan: number; hasScaleOrCurrency: boolean } | null {
  const cleaned = raw.trim()
  const hasCurrency = /(?:^[¥￥]|(?:人民币|元|块|圆)$)/u.test(cleaned)
  const core = cleaned.replace(/^[¥￥]\s*/u, '').replace(/\s*(?:人民币|元|块|圆)$/u, '').trim()

  // 1. 混合口语写法：1万8 / 1万8千 / 6千8 / 6千8百
  const mixedWan = /^(\d+(?:\.\d+)?)\s*万\s*(\d)\s*[千仟]?$/u.exec(core)
  if (mixedWan !== null) {
    const yuan = Math.round(Number(mixedWan[1]!) * 10_000 + Number(mixedWan[2]!) * 1_000)
    return Number.isFinite(yuan) ? { yuan, hasScaleOrCurrency: true } : null
  }
  const mixedQian = /^(\d+(?:\.\d+)?)\s*[千仟]\s*(\d)\s*[百佰]?$/u.exec(core)
  if (mixedQian !== null) {
    const yuan = Math.round(Number(mixedQian[1]!) * 1_000 + Number(mixedQian[2]!) * 100)
    return Number.isFinite(yuan) ? { yuan, hasScaleOrCurrency: true } : null
  }

  // 2. 标准数字 + 可选数量级（2.0 万 / 20,000 / 6.8k / 2w）
  const std = /^(\d[\d,]*(?:\.\d+)?)\s*(万|w|W|千|仟|k|K|百)?$/u.exec(core)
  if (std === null) return null
  const num = Number(std[1]!.replaceAll(',', ''))
  if (!Number.isFinite(num)) return null
  const unit = std[2]
  let mul = 1
  if (unit === '万' || unit === 'w' || unit === 'W') mul = 10_000
  else if (unit === '千' || unit === '仟' || unit === 'k' || unit === 'K') mul = 1_000
  else if (unit === '百') mul = 100

  const hasScaleOrCurrency = hasCurrency || unit !== undefined
  const yuan = Math.round(num * mul)
  if (!hasScaleOrCurrency && yuan < 100) return null
  return { yuan, hasScaleOrCurrency }
}

const TOKEN_PATTERN = new RegExp(
  [
    // 阿拉伯数字金额（含混合 1万8 / 2.0万 / 20,000元 / 6.8k）
    '(?:[¥￥]\\s*)?\\d[\\d,]*(?:\\.\\d+)?(?:\\s*(?:万\\s*\\d\\s*[千仟]?|[千仟]\\s*\\d\\s*[百佰]?|万|w|W|千|仟|k|K|百))?(?:\\s*(?:人民币|元|块|圆))?',
    // 纯中文金额（必须带万/千/百或元/块/圆）
    '[零〇一二两三四五六七八九壹贰叁肆伍陆柒捌玖十拾百佰千仟万点]{1,12}(?:万|千|仟|百|佰|元|块|圆)(?:[零〇一二两三四五六七八九壹贰叁肆伍陆柒捌玖十拾百佰千仟]{0,6}(?:人民币|元|块|圆)?)?',
  ].join('|'),
  'gu',
)

export function extractMoneyMentions(text: string): MoneyMention[] {
  const masked = maskNonMoneySpans(text)
  const mentions: MoneyMention[] = []

  for (const match of masked.matchAll(TOKEN_PATTERN)) {
    if (match.index === undefined) continue
    const raw = match[0]
    const start = match.index
    const end = start + raw.length

    // 确认右侧不是紧跟“年/月/日/层/公里”等非金额单位
    const rightSlice = text.slice(end, Math.min(text.length, end + 10))
    if (/^\s*[%％]/u.test(rightSlice)) continue
    const trimmedRaw = raw.trim()
    const endsWithScaleOrCurrency = /(?:万|千|仟|百|佰|元|块|圆|w|W|k|K)$/u.test(trimmedRaw)
    if (!endsWithScaleOrCurrency && NON_MONEY_UNIT_LOOKAHEAD.test(rightSlice)) continue
    if (/^\s*(?:年|月|日|号|层|公里|km|分贝|小时|分钟|次|套|家|人|个|项)/u.test(rightSlice)) continue

    if (/^[¥￥\d]/u.test(trimmedRaw)) {
      const parsed = parseArabicOrMixed(trimmedRaw)
      if (parsed === null) continue
      mentions.push({ raw: text.slice(start, end), yuan: parsed.yuan, start, end })
    } else {
      const stripped = trimmedRaw.replace(/\s*(?:人民币|元|块|圆)$/u, '').trim()
      if (!/[万千仟百佰]/u.test(stripped) && !/(?:人民币|元|块|圆)$/u.test(trimmedRaw)) continue
      const yuan = parsePureChineseInteger(stripped)
      if (yuan === null) continue
      mentions.push({ raw: text.slice(start, end), yuan, start, end })
    }
  }

  return mentions
}
