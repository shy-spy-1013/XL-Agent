/** 估算整个请求窗口。图片二进制不按文本重复收费。 */
export function estimateGenerateRequestTokens(
  options: { system?: unknown; messages?: unknown; tools?: unknown; toolHistory?: unknown; maxTokens?: number },
  opts: { maxTokens?: number; imageTokens?: number } = {},
) {
  let images = 0
  let units = 0
  for (const part of [options.system, options.messages, options.tools, options.toolHistory]) {
    if (part == null) continue
    const text = typeof part === 'string' ? part : JSON.stringify(part, (_, value) => {
      if (value?.type !== 'image') return value
      images++
      return null
    })
    for (const ch of text) units += /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}，。！？、；：]/u.test(ch) ? 16 : 7
  }
  const inputTokens = Math.ceil(units / 20) + images * (opts.imageTokens ?? 1200)
  const requested = opts.maxTokens ?? options.maxTokens
  const outputTokens = requested && Number.isFinite(requested) && requested > 0
    ? Math.min(65_536, Math.ceil(requested)) : 1024
  return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, images }
}
