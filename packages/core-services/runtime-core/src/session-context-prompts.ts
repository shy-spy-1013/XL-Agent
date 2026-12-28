/**
 * 方案 15 §15.5 · 压缩提示词原文（**照抄，不改写**）。
 *
 * 来源：OpenCode V2，commit `885df74024b6b540b63bfd487014252227713ea7`
 * （`packages/core/src/session/compaction.ts` 的 `SUMMARY_TEMPLATE` / `SUMMARY_RULES` /
 * `buildPrompt()` / `NUDGE`；官方文档 https://opencode.ai/v2/docs/compaction/）。
 * 本项目按第三阶段方案 §15.5 全文接入；实施时核对许可证：OpenCode 仓库为 MIT
 * （见该 commit 的 LICENSE），此处为提示词文本级复用，不复制其运行时实现。
 *
 * 纪律：
 * - 四段原文（首次 / 更新 / 旧格式更新补充 / 共用模板与规则 + 模板提醒）不得增删章节，
 *   **不增加 Task 状态章节**（v0.4 已撤回）；
 * - 本文件只提供常量与拼装函数；调用方只负责持久化、结构检查、失败处理与权威状态注入；
 * - 改动这里的任何一个字符都等于改动验收基线（黑箱验收会比对来源快照）。
 */

/** 首次压缩：开头指令原文。 */
export const COMPACT_FIRST_INSTRUCTION = [
  'You MUST summarize the conversation above into a structured summary that will be given to another agent to resume the work.',
].join('\n')

/** 更新既有检查点：开头指令原文与顺序。 */
export const COMPACT_UPDATE_INSTRUCTIONS = [
  'Update the existing checkpoint in the conversation above into one consolidated summary.',
  '',
  'Newer history always takes precedence over the existing checkpoint. Preserve previous information unless newer history clearly contradicts, supersedes, resolves, or makes it stale. If something is no longer relevant to continuing the work, you may remove it.',
  '',
  'Incorporate newer requirements, decisions, progress, and context. Reconcile Work State and Next Move: move completed work out of Active, remove resolved blockers and answered questions, and preserve unresolved or pending work.',
  '',
  'Return only the updated Markdown sections. Do not reproduce the `<conversation-checkpoint>`, `<summary>`, or `<recent-context>` wrapper tags from the previous checkpoint.',
].join('\n')

/** 旧检查点属于早期冗余格式时，追加这段原文。 */
export const COMPACT_LEGACY_FORMAT_INSTRUCTION = [
  'The existing checkpoint was written with an earlier format that recorded far more detail than this one asks for. Rewrite it at the level of detail described below rather than carrying its detail forward. Keep its requirements, decisions, and open questions; they came from earlier conversation with the user.',
].join('\n')

/** 首次与更新模式共用：指令、输出模板和规则原文。 */
export const COMPACT_SHARED_INSTRUCTIONS = [
  'Summarize only what the user and the assistant said and did. Leave out instructions and setup the assistant was given rather than told by the user: repository conventions, instruction files such as AGENTS.md, and environment details like the session ID. The next agent receives current versions of all of these separately.',
  '',
  "You MUST use this format for your response (you may omit sections that aren't applicable). Do not include the <template> tags in your response.",
  '<template>',
  '## Objective',
  '- [one or two brief sentences describing what the user is trying to accomplish]',
  '',
  '## Requirements',
  '- [constraints, preferences, requirements, and scope boundaries stated by the user, or "(none)"]',
  '',
  '## Decisions',
  '- [decisions already made and why, or "(none)"]',
  '',
  '## Work State',
  'Break the objective into smaller goals and report which are completed, which are being worked on, and which are blocked.',
  '### Completed',
  '- [goals that have been completed; otherwise "(none)"]',
  '',
  '### Active',
  '- [goals currently being worked on; otherwise "(none)"]',
  '',
  '### Blocked',
  '- [anything blocking progress, and why; otherwise "(none)"]',
  '',
  '## Next Move',
  '1. [ordered list of next actions, or "(none)"]',
  '',
  '## Relevant Files',
  'List the files and directories, other than the current working directory, that another agent would need to open to continue this work. Include at most 15, most important first. Do not list every file that was read or changed. Include paths outside the current working directory when relevant. If none, write "(none)".',
  '- `[file or directory path]`: [brief reason it matters]',
  '',
  '## Important Context',
  '- [facts the next agent cannot continue without and cannot easily find on its own; or "(none)"]',
  '</template>',
  '',
  'Rules:',
  '- Keep each section concise. Use terse, single-line bullets, not prose paragraphs or nested lists.',
  '- Prefer short references over detailed restatement. It is fine to leave out information the next agent can recover from the code or the files listed above.',
  '- Preserve exact file paths, symbols, commands, error strings, URLs, and identifiers.',
  '- Carry forward only user questions or requests that remain unanswered or require further action. Do not repeat ones that newer history has answered or resolved. Preserve exact wording when carrying one forward.',
  '- Preserve consequential workflow state, including whether changes are uncommitted, committed, pushed, under review, or merged.',
  '- Do not mention the summary process or that context was compacted.',
  '',
  'Do not continue the task or call tools.',
  '',
  'Return only the structured summary in the requested format. Do not include a preamble, explanation, or other commentary.',
].join('\n')

/** 模型输出不符合模板时的提醒原文（OpenCode `NUDGE`）。 */
export const COMPACT_TEMPLATE_NUDGE = [
  'The previous response did not fill in the required summary template. Do not call tools. Return the summary as text using the exact section headings from the template.',
].join('\n')

export const COMPACT_HARDENING_ADDENDUM = [
  'Additional project requirements for the summary (apply to the sections above; do not add new headings):',
  '- 背景与目标（`## Objective`）：写清用户最终要达成什么；不要把目标改写成过程、工具流水账或「已讨论」这类空话。',
  '- 当前状态与下一步（`## Work State` / `## Next Move`）：逐条写清已完成 / 进行中 / 被阻塞，以及接手后的第一件事。',
  '- 关键决策与已否决方案（`## Decisions`）：除已定方案及原因外，**必须记录被否决或放弃的方案及否决原因**（含失败尝试），'
    + '让接手的 agent 不再重踩同一个坑；没有则写 "(none)"。',
  '- 涉及文件路径（`## Relevant Files`）：保留精确路径（含工作区外的关键文件），不合并、不改写。',
  '- 不可妥协的硬约束与需求（`## Requirements`）：用户提出的限制、验收标准、安全 / 授权 / 数据红线必须逐条原样保留；'
    + '**不得概括、软化或删除**（这些约束同时由运行时在每轮请求中另行注入，摘要与之冲突时以运行时为准）。',
].join('\n')

/** 结构化摘要模板要求出现的章节（结构合法 ≠ 语义质量 PASS）。 */
export const COMPACT_REQUIRED_HEADINGS = [
  '## Objective',
  '## Requirements',
  '## Decisions',
  '## Work State',
  '## Next Move',
  '## Relevant Files',
  '## Important Context',
] as const

/** 旧格式识别（早期冗余摘要）——只用于决定是否追加「旧格式」补充原文。 */
export function isLegacyCompactionSummary(text: string): boolean {
  return text.includes('## Primary Request and Intent')
    || text.includes('## Key Technical Concepts')
    || text.includes('## Current Work')
}

/** 按模式拼装一次压缩请求的最终指令。 */
export function buildCompactionPrompt(input: { mode: 'first' | 'update'; legacyCheckpoint?: boolean }): string {
  const head = input.mode === 'first'
    ? COMPACT_FIRST_INSTRUCTION
    : [
        COMPACT_UPDATE_INSTRUCTIONS,
        ...(input.legacyCheckpoint === true ? ['', COMPACT_LEGACY_FORMAT_INSTRUCTION] : []),
      ].join('\n')
  return `${head}\n\n${COMPACT_SHARED_INSTRUCTIONS}`
}

/**
 * 本项目实际发给模型的压缩指令：OpenCode 原文 + 项目加固附录（M2）。
 *
 * 原文与「是否合规」的校验仍走 {@link buildCompactionPrompt} / {@link missingTemplateHeadings}，
 * 快照互证测试因此不受影响；加固只规定既有章节必须写什么。
 */
export function buildProjectCompactionPrompt(input: { mode: 'first' | 'update'; legacyCheckpoint?: boolean }): string {
  return `${buildCompactionPrompt(input)}\n\n${COMPACT_HARDENING_ADDENDUM}`
}

/**
 * 结构检查：七个章节标题齐全且摘要有非空正文。
 * 返回缺失的章节标题（空数组 = 结构合法）。
 */
export function missingTemplateHeadings(text: string): string[] {
  const seen = new Set<string>()
  let fence = ''
  let hasBody = false
  for (const line of text.split(/\r\n?|\n/u)) {
    // 示例代码和正文里提到的标题都不能代替实际章节。
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line)
    if (fence) {
      if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = ''
      continue
    }
    if (marker) {
      fence = marker[1]
      continue
    }
    const heading = /^ {0,3}##[ \t]+(.+)$/u.exec(line)
    if (heading) {
      const name = '## ' + heading[1].trimEnd().replace(/[ \t]+#+$/u, '')
      if (COMPACT_REQUIRED_HEADINGS.some(required => required === name)) seen.add(name)
    } else if (seen.size && line.trim() && !/^\s*#{1,6}(?:\s|$)/u.test(line)) {
      hasBody = true
    }
  }
  return COMPACT_REQUIRED_HEADINGS.filter(heading => !hasBody || !seen.has(heading))
}
