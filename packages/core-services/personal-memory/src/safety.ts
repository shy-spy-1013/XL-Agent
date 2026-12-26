export type MemorySubject = 'self' | 'family' | 'other'

export function memorySubject(value: unknown): MemorySubject | undefined {
  return value === 'self' || value === 'family' || value === 'other' ? value : undefined
}

export function subjectLabel(subject: MemorySubject | null): string {
  return subject === 'self' ? '用户本人' : subject === 'family' ? '家人（非本人）'
    : subject === 'other' ? '他人（非本人）' : '按原文核实，不默认本人'
}

/** 模型显式标记之外，兜底保留直接写入的明确风险原文。匹配只决定披露，不判定诊断或对象。 */
export function safetySignal(text: string): boolean {
  return /过敏|禁用|禁服|(?:禁止|严禁|不能|不可|不得)(?:服用|用药|吃药|混用)|用药禁忌|药物禁忌|禁忌症|致命风险|危及生命|anaphyla|severe allergy/iu.test(text)
}

export function healthTopic(row: { content: string; summary: string; tags: string[] }): boolean {
  const text = [row.summary, ...row.tags, row.content].join(' ')
  return safetySignal(text) || /健康|饮食|食物|食品|忌口|禁忌|医嘱|用药|药物|药品|不能吃|不能喝|不耐受|零食|安全约束|allerg/iu.test(text)
}

/** 只认具体亲属。归一常见称呼，保留长幼和排行，避免两个孩子之间串写。 */
const KIN = /(?:大|小|二|三)?(?:女儿|儿子|闺女|孙子|孙女|外孙女?|女婿|儿媳)|父亲|爸爸|爸|母亲|妈妈|妈|妻子|太太|老婆|丈夫|老公|爱人|配偶|哥哥|姐姐|弟弟|妹妹|表[哥弟姐妹]|堂[哥弟姐妹]|爷爷|奶奶|外公|外婆|姥姥|姥爷|岳父|岳母|公公|婆婆/gu
const THIRD = /朋友|同事|同学|同桌|同伴|室友|舍友|客户|顾客|老板|领导|邻居|同僚|队友|同乡|伙伴|同门|同仁|网友|同组|上司|对方|他人|别人|来宾|客人|房东|前任|闺蜜|校友|学长|学妹|同窗|同乡人|\b(?:friend|classmate|colleague|coworker)\b/iu
const KIN_ALIAS: Record<string, string> = { 妈妈: '母亲', 妈: '母亲', 爸爸: '父亲', 爸: '父亲', 太太: '妻子', 老婆: '妻子', 老公: '丈夫', 闺女: '女儿' }

export function familyMember(text: string): string | undefined {
  const members = new Set((text.match(KIN) ?? []).map((word) => KIN_ALIAS[word] ?? word))
  return members.size === 1 ? [...members][0] : undefined
}

export function sameOwner(subject: MemorySubject | null, a: string, b: string): boolean {
  if (subject === 'self') return ![a, b].some((t) => THIRD.test(t) || t.match(KIN))
  if (subject === 'family') return !!familyMember(a) && familyMember(a) === familyMember(b)
    && ![a, b].some((t) => THIRD.test(t))
  return false
}

export function evidenceClause(text: string, evidence: string): string {
  const start = text.indexOf(evidence)
  const prefix = text.slice(0, start).split(/[。！？；，,;\n]/u).at(-1) ?? ''
  const suffix = text.slice(start + evidence.length).split(/[。！？；，,;\n]/u)[0]!
  return prefix + evidence + suffix
}

/** 检查正文是否借用了其他人分句中独有的细节，如「住成都」「不吃辣」。
 * 只比较具体信息，不把前情或别人的事实当作正向证据。 */
export function borrowedDetail(content: string, evidence: string, turns: readonly { text: string }[]): boolean {
  const outside = turns.flatMap(({ text }) => text.split(/[。！？；，,;\n]/u))
    .filter((part) => (THIRD.test(part) || part.match(KIN) || /^(他|她)/u.test(part.trim())) && !part.includes(evidence))
  if (!outside.length) return false
  const clean = (text: string) => text.replace(/用户本人|自己|个人|我|喜欢|偏好|习惯|过敏|长期|严重|每天|不能|平时|经常|一直|目前|[的了]/gu, ' ')
  const fact = clean(content)
  const source = clean(evidence)
  const others = outside.map(clean)
  for (let i = 1; i < fact.length; i++) {
    const pair = fact.slice(i - 1, i + 1)
    if (!/\s/u.test(pair) && !source.includes(pair) && others.some((other) => other.includes(pair))) return true
  }
  return false
}

export function attributedTo(subject: MemorySubject, text: string, evidence: string, content: string): boolean {
  // 检查片段所在分句，不能把「我同事不吃辣」裁成「不吃辣」再冒充本人。
  const start = text.indexOf(evidence)
  if (start < 0 || start !== text.lastIndexOf(evidence)) return false
  const clause = evidenceClause(text, evidence)
  if (subject === 'other') return THIRD.test(clause) && THIRD.test(content)
  if (!sameOwner(subject, clause, content)) return false
  if (subject === 'family') return familyMember(evidence) === familyMember(content)
    && !/(?:他的|她的|他家|她家|朋友的|同事的|我本人|我自己)/u.test(clause)
    && !/^(?:我(?:本人|自己)?(?:住|在|对|不|喜欢)|用户本人)/u.test(content)
  if (/(?<!吉|其)[他她]|人家|帮别人|替人|转述|据说|听说|假如|假设|如果|[“「"]/u.test(clause)) return false
  // 多人同句，必须有本人指称。单独的长效交互指令也可明确指向用户。
  if (/我(?:帮|替|给|为).{1,10}(?:订|买|点|查|找|安排|挑)/u.test(clause)) return false
  const firstPerson = /我(?!们)|本人|咱|\b(?:I|my)\b/iu.test(clause)
  if (!firstPerson && (THIRD.test(text) || text.match(KIN))) return false
  return firstPerson || /^(?:以后|今后|每次|每回|始终|一律|请一直)/u.test(clause.trim())
}
