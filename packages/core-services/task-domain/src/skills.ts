import { sha256Hex } from '@personal/persistence'


export interface SkillPermissions {
  tools: string[]
  scopes: string[]
}

export interface SkillManifest {
  /** 目录名（扫描器给）；frontmatter 里的 `name` 只作为展示名。 */
  skillId: string
  name: string
  description: string
  version: string
  scope: string
  permissions: SkillPermissions
  /** 投影来源（`<asset_id>@<version>`）；手写 Skill 为 null。 */
  projectedFrom: string | null
}

export interface ParsedSkillMarkdown {
  frontmatter: Record<string, unknown>
  body: string
}

export class SkillFormatError extends Error {
  readonly code = 'EXIT_INVALID_COMMAND'

  constructor(message: string) {
    super(message)
    this.name = 'SkillFormatError'
  }
}

function stripQuotes(value: string): string {
  const text = value.trim()
  if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) {
    return text.slice(1, -1)
  }
  return text
}

function parseScalar(value: string): unknown {
  const text = stripQuotes(value)
  if (text === 'true') return true
  if (text === 'false') return false
  if (text === 'null' || text === '~') return null
  if (/^-?\d+$/u.test(text)) return Number(text)
  if ((text.startsWith('{') && text.endsWith('}')) || (text.startsWith('[') && text.endsWith(']'))) {
    try {
      return JSON.parse(text) as unknown
    } catch {
      // 不是 JSON 就按普通字符串处理（frontmatter 里允许 `{a: b}` 这类文本）。
    }
  }
  return text
}

/**
 * 极简 YAML frontmatter 解析（只支持 Skill 需要的子集）：
 * - 顶层 `key: value`；
 * - 一层嵌套 map（如 `permissions:` → `tools:`）；
 * - 列表项 `- value`（可属于顶层 key 或嵌套 key）；
 * - 内联 JSON（`permissions: {"tools":["run_command"]}`）。
 *
 * 不做通用 YAML：完整 YAML 的锚点 / 多文档 / 标签对本场景没有价值，反而扩大攻击面。
 */
export function parseSkillFrontmatter(markdown: string): ParsedSkillMarkdown {
  if (!markdown.startsWith('---\n') && !markdown.startsWith('---\r\n')) {
    throw new SkillFormatError('SKILL.md 必须以 YAML frontmatter 开头（---）')
  }
  const normalized = markdown.replace(/\r\n/gu, '\n')
  const end = normalized.indexOf('\n---', 4)
  if (end === -1) throw new SkillFormatError('SKILL.md 的 frontmatter 缺少结束标记（---）')
  const header = normalized.slice(4, end)
  const body = normalized.slice(end + 4).replace(/^\n+/u, '')
  const root: Record<string, unknown> = {}
  let currentKey: string | null = null
  let nested: Record<string, unknown> | null = null
  let listKey: string | null = null
  for (const rawLine of header.split('\n')) {
    if (rawLine.trim().length === 0 || rawLine.trimStart().startsWith('#')) continue
    const indent = rawLine.length - rawLine.trimStart().length
    const line = rawLine.trim()
    if (line.startsWith('- ')) {
      const value = parseScalar(line.slice(2))
      if (nested !== null && listKey !== null) {
        const existing = Array.isArray(nested[listKey]) ? nested[listKey] as unknown[] : []
        existing.push(value)
        nested[listKey] = existing
        continue
      }
      if (currentKey !== null) {
        const existing = Array.isArray(root[currentKey]) ? root[currentKey] as unknown[] : []
        existing.push(value)
        root[currentKey] = existing
      }
      continue
    }
    const colon = line.indexOf(':')
    if (colon === -1) continue
    const key = line.slice(0, colon).trim()
    const rawValue = line.slice(colon + 1).trim()
    if (key.length === 0) continue
    if (indent === 0) {
      nested = null
      listKey = null
      currentKey = key
      if (rawValue.length === 0) {
        // 可能是嵌套 map 或顶层列表；先占位，后续行决定。
        root[key] = []
        continue
      }
      root[key] = parseScalar(rawValue)
      continue
    }
    // 缩进行：属于上一个顶层 key 的嵌套 map。
    if (currentKey === null) continue
    if (nested === null) {
      nested = {}
      root[currentKey] = nested
    }
    if (rawValue.length === 0) {
      listKey = key
      nested[key] = []
      continue
    }
    nested[key] = parseScalar(rawValue)
    listKey = null
  }
  return { frontmatter: root, body }
}

function stringList(value: unknown): string[] {
  if (typeof value === 'string') return value.trim().length === 0 ? [] : [value.trim()]
  if (!Array.isArray(value)) return []
  return value
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((item) => item.length > 0)
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

/** frontmatter → 归一清单（目录名是身份；description / version / scope 缺省有明确兜底）。 */
export function normalizeSkillManifest(input: {
  skillId: string
  frontmatter: Record<string, unknown>
  fallbackDescription?: string
}): SkillManifest {
  const skillId = input.skillId.trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/u.test(skillId)) {
    throw new SkillFormatError(`Skill 目录名不合法（只允许字母数字 . _ -，且不超过 120 字符）：${JSON.stringify(skillId)}`)
  }
  const name = typeof input.frontmatter.name === 'string' && input.frontmatter.name.trim().length > 0
    ? input.frontmatter.name.trim()
    : skillId
  const description = typeof input.frontmatter.description === 'string' && input.frontmatter.description.trim().length > 0
    ? input.frontmatter.description.trim()
    : (input.fallbackDescription ?? '')
  const version = typeof input.frontmatter.version === 'string' && input.frontmatter.version.trim().length > 0
    ? input.frontmatter.version.trim()
    : typeof input.frontmatter.version === 'number'
      ? String(input.frontmatter.version)
      : '0'
  const scope = typeof input.frontmatter.scope === 'string' && input.frontmatter.scope.trim().length > 0
    ? input.frontmatter.scope.trim()
    : 'global'
  const permissionsRecord = recordOf(input.frontmatter.permissions)
  const permissions: SkillPermissions = {
    tools: stringList(permissionsRecord.tools),
    scopes: stringList(permissionsRecord.scopes),
  }
  const projectedRaw = typeof input.frontmatter.projected_from === 'string'
    ? input.frontmatter.projected_from.trim()
    : typeof input.frontmatter.projectedFrom === 'string'
      ? input.frontmatter.projectedFrom.trim()
      : ''
  const projectedFrom = /^[A-Za-z0-9._-]+@\d+$/u.test(projectedRaw) ? projectedRaw : null
  return { skillId, name, description, version, scope, permissions, projectedFrom }
}

/** `SKILL.md` 内容的摘要（扫描器用；正文与 frontmatter 都算——任何改动都会变）。 */
export function skillEntryDigest(markdown: string): string {
  return sha256Hex(markdown)
}

/**
 * 保守 token 估算：CJK / 全角字符按 1 token/字，其他按 1 token/4 字符。
 * 比真实分词器偏保守（宁少注入，不超预算）。
 */
export function estimateSkillTokens(text: string): number {
  let tokens = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (
      (code >= 0x2e80 && code <= 0x9fff)
      || (code >= 0xac00 && code <= 0xd7af)
      || (code >= 0xf900 && code <= 0xfaff)
      || (code >= 0xff00 && code <= 0xffef)
    ) {
      tokens += 1
    } else {
      tokens += 0.25
    }
  }
  return Math.ceil(tokens)
}

export const SKILL_INJECTION_MAX_TOKENS = 400
export const SKILL_MAX_ACTIVE_INJECTED = 5
const SKILL_REFERENCES_HINT_MAX = 160

/**
 * 单个 Skill 的注入摘要（≤400 tokens）。
 *
 * 注意：这里只描述「可以做哪些工具申请」——**不是授权**。真正的工具执行仍走沙箱 /
 * 授权门；Skill 权限清单只是披露申请的边界。
 */
export function renderSkillInjection(manifest: SkillManifest, options: { rootPath?: string } = {}): string {
  const tools = manifest.permissions.tools
  const lines: string[] = []
  lines.push(`### Skill: ${manifest.name}（${manifest.skillId}@${manifest.version}）`)
  if (manifest.description.length > 0) lines.push(manifest.description)
  lines.push(`scope: ${manifest.scope}`)
  if (tools.length > 0) {
    lines.push(`可申请披露的工具（仍受沙箱 / 授权门约束）：${tools.join('、')}`)
  } else {
    lines.push('未声明可申请披露的工具（只能使用核心工具）')
  }
  if (manifest.permissions.scopes.length > 0) lines.push(`可申请范围：${manifest.permissions.scopes.join('、')}`)
  if (manifest.projectedFrom !== null) {
    lines.push(`来源：由记忆工作流投影（${manifest.projectedFrom}）；正文见 references/workflow.md`)
  }
  if (options.rootPath !== undefined && options.rootPath.length > 0) {
    lines.push(`目录：${options.rootPath}（references/ assets/ 为只读白名单，用 run_command 读取）`)
  } else {
    lines.push('参考文件：references/ 下按需读取（只读白名单）')
  }
  let text = lines.join('\n')
  if (estimateSkillTokens(text) <= SKILL_INJECTION_MAX_TOKENS) return text
  // 按字符逐段裁剪到预算内（保留首行与关键信息）。
  while (estimateSkillTokens(`${text}…`) > SKILL_INJECTION_MAX_TOKENS && text.length > 32) {
    text = text.slice(0, Math.max(24, Math.floor(text.length * 0.9)))
  }
  return `${text}…`
}

/** 列表里 references 提示的截断（不进模型上下文，只给 UI / bus）。 */
export function renderSkillReferencesHint(paths: readonly string[]): string {
  const text = paths.join('、')
  return text.length <= SKILL_REFERENCES_HINT_MAX ? text : `${text.slice(0, SKILL_REFERENCES_HINT_MAX - 1)}…`
}

/** 一个 Skill 是否允许申请某个工具的披露（清单外 = 明确拒绝，不扩权）。 */
export function skillPermissionAllows(
  permissions: SkillPermissions,
  toolName: string,
): { allowed: boolean; reason: string } {
  const tool = toolName.trim()
  if (tool.length === 0) return { allowed: false, reason: '工具名为空' }
  if (permissions.tools.includes(tool)) return { allowed: true, reason: '在 Skill 权限清单内' }
  return {
    allowed: false,
    reason: `工具 ${tool} 不在该 Skill 的权限清单内（Skill 不扩权）：允许 ${permissions.tools.length === 0 ? '（空）' : permissions.tools.join(' / ')}`,
  }
}

/**
 * 多个 ACTIVE Skill 对某工具的联合判定：只要有一个 Skill 明确列出该工具就允许。
 * 没有归属 Skill 时返回 `attributed:false`（调用方按常规工具策略处理，不由 Skill 扩权）。
 */
export function skillToolDisclosureVerdict(input: {
  active: ReadonlyArray<{ skillId: string; permissions: SkillPermissions }>
  toolName: string
  skillId?: string
}): { allowed: boolean; attributed: boolean; skillId: string | null; reason: string } {
  if (input.skillId !== undefined) {
    const target = input.active.find((skill) => skill.skillId === input.skillId)
    if (target === undefined) {
      return { allowed: false, attributed: true, skillId: input.skillId, reason: `Skill ${input.skillId} 未激活` }
    }
    const verdict = skillPermissionAllows(target.permissions, input.toolName)
    return { allowed: verdict.allowed, attributed: true, skillId: target.skillId, reason: verdict.reason }
  }
  const allowing = input.active.find((skill) => skill.permissions.tools.includes(input.toolName))
  if (allowing === undefined) {
    return {
      allowed: false,
      attributed: input.active.length > 0,
      skillId: null,
      reason: input.active.length === 0 ? '没有已激活的 Skill' : `没有已激活 Skill 声明工具 ${input.toolName}`,
    }
  }
  return { allowed: true, attributed: true, skillId: allowing.skillId, reason: '在已激活 Skill 的权限清单内' }
}

/** 由记忆资产 id 派生投影 Skill 的稳定 slug（只允许安全文件名字符）。 */
export function workflowSkillSlugOf(assetId: string): string {
  const safe = assetId.replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '')
  // 全非法 / 超长 id 不能都退化成同一个名字（会互相覆盖投影）：用稳定 hash 后缀区分。
  const base = safe.length === 0
    ? `asset-${sha256Hex(assetId).slice(0, 12)}`
    : safe.length <= 80
      ? safe
      : `${safe.slice(0, 64)}-${sha256Hex(assetId).slice(0, 8)}`
  return `workflow-${base}`
}
