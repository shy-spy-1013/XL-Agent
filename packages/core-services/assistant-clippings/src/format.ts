import { CLIPPING_CATEGORIES, CLIPPING_KINDS, PHOTO_EXTENSIONS, type PhotoExtension, type ClippingInput } from './contract.ts'

type Naming = Pick<ClippingInput, 'kind' | 'beijingDate' | 'category' | 'topicSummary'>

export function buildClippingDrivePath(input: Naming & { existingNames?: Iterable<string>; baseFolder?: string }): string {
  const { kind, beijingDate, category } = input
  if (!CLIPPING_KINDS.includes(kind) || !CLIPPING_CATEGORIES.includes(category)
    || !/^\d{4}-\d\d-\d\d$/u.test(beijingDate) || !Number.isFinite(Date.parse(beijingDate))
    || new Date(beijingDate).toISOString().slice(0, 10) !== beijingDate) throw new Error('请核对分类和日期。')
  const safe = input.topicSummary.normalize('NFKC')
    .replace(/__PATH_SEPARATOR_(?:POSIX|WINDOWS)__|[\p{Cc}\p{Cf}\\/:*?"<>|%#]|\.{2,}/giu, ' ')
    .replace(/\s+/gu, ' ').trim()
  const topic = Array.from(safe).slice(0, 36).join('').replace(/^[. ]+|[. ]+$/gu, '')
  if (!topic) throw new Error('请填写能说明内容的主题摘要。')
  const base = beijingDate + '_' + category + '_' + topic
  const names = new Set(Array.from(input.existingNames ?? [], name => name.split('/').at(-1)!.normalize('NFKC').toLowerCase()))
  let filename = base + '.md'
  for (let i = 2; names.has(filename.toLowerCase()); i++) filename = base + '-' + i + '.md'
  const folder = (input.baseFolder ?? '/晓灵').replace(/\/+$/u, '')
  return folder + '/' + (kind === 'photo_archive' ? '档案' : '剪藏') + '/' + beijingDate.slice(0, 7) + '/' + filename
}

export function buildPhotoArchivePairPaths(input: Omit<Naming, 'kind'> & {
  imageExt: PhotoExtension; existingNames?: Iterable<string>; baseFolder?: string
}) {
  if (!PHOTO_EXTENSIONS.includes(input.imageExt)) throw new Error('不支持此图片格式。')
  // 将所有同名图片投影为占用的 .md，统一执行清洗、长度限制和编号。
  const names = Array.from(input.existingNames ?? [], name =>
    name.normalize('NFKC').replace(/\.(?:jpe?g|png|webp|gif)$/iu, '.md'))
  const mdPath = buildClippingDrivePath({ ...input, kind: 'photo_archive', existingNames: names })
  return { mdPath, imagePath: mdPath.slice(0, -3) + '.' + input.imageExt }
}

export function containsSensitiveSecret(input: Partial<ClippingInput> | string): boolean {
  const values = typeof input === 'string' ? [input] : [
    input.title, input.topicSummary, input.sourceUrl, input.sourceLabel, input.summary, input.excerpt,
    ...(input.tags ?? []), ...(input.keyPoints ?? []), ...(input.fields ?? []).map(f => f.label + '：' + f.value),
  ]
  const text = values.join('\n').normalize('NFKC').replace(/\p{Cf}/gu, '')
  return /(?:密码|口令|验证码|授权码|密钥|安全码|\b(?:pin|cvv2?|cvc2?|otp|password|passcode|api[ _-]?key)(?![a-z]))(?:码)?\s*(?:(?:为|是|[:=])\s*\S+|[a-z0-9!@#$%^&*_.-]{3,})/iu.test(text)
    || /\bsk-[a-z0-9_-]{8,}|\d{4,8}\s*(?:是|为)(?:您|你)?的?(?:短信)?验证码|-----BEGIN [A-Z ]*PRIVATE KEY-----/iu.test(text)
}

function line(value: string): string {
  return value.replace(/\s+/gu, ' ').trim().replace(/[<>]/gu, c => c === '<' ? '&lt;' : '&gt;')
}

export function renderClippingMarkdown(input: ClippingInput): string {
  const { title, sourceUrl, sourceLabel, summary, keyPoints, tags, excerpt } = input
  if (!title.trim() || !summary.trim() || !keyPoints.length || keyPoints.some(p => !p.trim())) throw new Error('请补全标题、摘要和要点。')
  if (sourceUrl && (!URL.canParse(sourceUrl) || !/^https?:\/\//iu.test(sourceUrl) || /[\s<>]/u.test(sourceUrl))) throw new Error('请核对原链接。')
  return [
    '# ' + line(input.topicSummary), '',
    '- 原标题：' + line(title),
    '- 来源：' + line(sourceLabel || (sourceUrl ? new URL(sourceUrl).hostname : '未提供')),
    '- 原链接：' + (sourceUrl || '未提供'),
    ...(input.imageDrivePath ? ['- 原图路径：' + line(input.imageDrivePath)] : []),
    '- 剪藏日期：' + input.beijingDate,
    '- 分类：' + input.category,
    '- 标签：' + (tags?.map(line).join('、') || '无'),
    '- 一句话摘要：' + line(summary), '',
    '## 核心要点', '', ...keyPoints.map(p => '- ' + line(p)),
    ...(input.fields?.length ? ['', '## 结构化明细', '',
      ...input.fields.map(f => '- ' + line(f.label) + '：' + line(f.value))] : []),
    ...(excerpt?.trim() ? ['', '## 整理摘录', '', excerpt.trim()] : []), '',
  ].join('\n')
}
