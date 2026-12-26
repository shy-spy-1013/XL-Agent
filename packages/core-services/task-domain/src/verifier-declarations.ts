import { createHash } from 'node:crypto'
import { DomainError } from './errors.ts'
import { VERIFIER_TYPES, type VerifierType } from './states.ts'


// ───────────────────────── 声明五形（任务卡 §7） ─────────────────────────

/** JSON 标量 / 容器类型名（SCHEMA 验证器的 `field_types` 词表，A6 的自定子集）。 */
export const SCHEMA_FIELD_TYPES = ['string', 'number', 'boolean', 'object', 'array'] as const
export type SchemaFieldType = (typeof SCHEMA_FIELD_TYPES)[number]

export interface CommandVerifierDeclaration {
  type: 'COMMAND'
  /** 命令行（argv 数组，不经过 shell：没有引号 / 通配符注入面）。 */
  command: string[]
  /** 工作目录；省略时由执行器用 `workdir` 填。 */
  cwd?: string
  timeout_ms: number
  expected_exit_code: number
  version: string
}

export interface SchemaVerifierDeclaration {
  type: 'SCHEMA'
  constraints: {
    required_fields?: string[]
    field_types?: Record<string, SchemaFieldType>
    row_count?: { min?: number; max?: number }
    forbidden_fields?: string[]
  }
  version: string
}

export interface SourceVerifierDeclaration {
  type: 'SOURCE'
  min_sources: number
  require_local_pointers: boolean
  version: string
}

export interface CustomVerifierDeclaration {
  type: 'CUSTOM'
  plugin: string
  params: Record<string, unknown>
  version: string
}

export interface HumanVerifierDeclaration {
  type: 'HUMAN'
  question: string
  acceptance_items: string[]
  version: string
}

export type VerifierDeclaration =
  | CommandVerifierDeclaration
  | SchemaVerifierDeclaration
  | SourceVerifierDeclaration
  | CustomVerifierDeclaration
  | HumanVerifierDeclaration

/** 各类验证器的默认版本号（声明没写 `version` 时用它；参与哈希）。 */
export const DEFAULT_VERIFIER_VERSIONS: Readonly<Record<VerifierType, string>> = {
  COMMAND: 'COMMAND@1',
  SCHEMA: 'SCHEMA@1',
  SOURCE: 'SOURCE@1',
  CUSTOM: 'CUSTOM@1',
  HUMAN: 'HUMAN@1',
}

export const DEFAULT_COMMAND_TIMEOUT_MS = 30_000

// ───────────────────────── 规范化（解析 + 默认值） ─────────────────────────

function invalid(message: string): never {
  throw new DomainError('EXIT_INVALID_COMMAND', message)
}

function requireObject(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    invalid(`${what} 必须是对象`)
  }
  return value as Record<string, unknown>
}

function requireText(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) invalid(`${what} 必须是非空字符串`)
  return value
}

function optionalText(value: unknown, what: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || value.trim().length === 0) invalid(`${what} 必须是非空字符串`)
  return value
}

function requireInteger(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) invalid(`${what} 必须是整数`)
  return value
}

function optionalInteger(value: unknown, what: string): number | undefined {
  if (value === undefined || value === null) return undefined
  return requireInteger(value, what)
}

function optionalBoolean(value: unknown, what: string): boolean | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') invalid(`${what} 必须是布尔值`)
  return value
}

function requireStringArray(value: unknown, what: string): string[] {
  if (!Array.isArray(value) || value.length === 0) invalid(`${what} 必须是非空字符串数组`)
  return value.map((item, index) => requireText(item, `${what}[${index}]`))
}

function optionalStringArray(value: unknown, what: string): string[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) invalid(`${what} 必须是字符串数组`)
  return value.map((item, index) => requireText(item, `${what}[${index}]`))
}

function parseCommand(value: Record<string, unknown>): CommandVerifierDeclaration {
  const command = requireStringArray(value.command, 'COMMAND 声明的 command')
  const timeoutMs = optionalInteger(value.timeout_ms, 'COMMAND 声明的 timeout_ms') ?? DEFAULT_COMMAND_TIMEOUT_MS
  if (timeoutMs <= 0) invalid(`COMMAND 声明的 timeout_ms 必须是正整数，收到 ${timeoutMs}`)
  const expected = optionalInteger(value.expected_exit_code, 'COMMAND 声明的 expected_exit_code') ?? 0
  const cwd = optionalText(value.cwd, 'COMMAND 声明的 cwd')
  return {
    type: 'COMMAND',
    command,
    ...(cwd === undefined ? {} : { cwd }),
    timeout_ms: timeoutMs,
    expected_exit_code: expected,
    version: optionalText(value.version, 'COMMAND 声明的 version') ?? DEFAULT_VERIFIER_VERSIONS.COMMAND,
  }
}

function parseFieldTypes(value: unknown): Record<string, SchemaFieldType> | undefined {
  if (value === undefined || value === null) return undefined
  const record = requireObject(value, 'SCHEMA 声明的 constraints.field_types')
  const result: Record<string, SchemaFieldType> = {}
  for (const key of Object.keys(record).sort()) {
    const raw = record[key]
    const name = String(raw ?? '').toLowerCase()
    if (!(SCHEMA_FIELD_TYPES as readonly string[]).includes(name)) {
      invalid(
        `SCHEMA 声明的 constraints.field_types.${key} 取值 ${JSON.stringify(raw)} 不在 ${SCHEMA_FIELD_TYPES.join(' / ')} 内`,
      )
    }
    result[key] = name as SchemaFieldType
  }
  return result
}

function parseRowCount(value: unknown): { min?: number; max?: number } | undefined {
  if (value === undefined || value === null) return undefined
  const record = requireObject(value, 'SCHEMA 声明的 constraints.row_count')
  const min = optionalInteger(record.min, 'SCHEMA 声明的 constraints.row_count.min')
  const max = optionalInteger(record.max, 'SCHEMA 声明的 constraints.row_count.max')
  if (min === undefined && max === undefined) {
    invalid('SCHEMA 声明的 constraints.row_count 至少要有 min 或 max 之一')
  }
  if (min !== undefined && min < 0) invalid('SCHEMA 声明的 constraints.row_count.min 必须是非负整数')
  if (max !== undefined && max < 0) invalid('SCHEMA 声明的 constraints.row_count.max 必须是非负整数')
  if (min !== undefined && max !== undefined && max < min) {
    invalid(`SCHEMA 声明的 constraints.row_count 区间自相矛盾：min=${min} > max=${max}`)
  }
  return { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) }
}

function parseSchema(value: Record<string, unknown>): SchemaVerifierDeclaration {
  const constraints = requireObject(value.constraints, 'SCHEMA 声明的 constraints')
  const requiredFields = optionalStringArray(constraints.required_fields, 'SCHEMA 声明的 constraints.required_fields')
  const forbiddenFields = optionalStringArray(
    constraints.forbidden_fields,
    'SCHEMA 声明的 constraints.forbidden_fields',
  )
  const fieldTypes = parseFieldTypes(constraints.field_types)
  const rowCount = parseRowCount(constraints.row_count)
  return {
    type: 'SCHEMA',
    constraints: {
      ...(requiredFields === undefined ? {} : { required_fields: requiredFields }),
      ...(fieldTypes === undefined ? {} : { field_types: fieldTypes }),
      ...(rowCount === undefined ? {} : { row_count: rowCount }),
      ...(forbiddenFields === undefined ? {} : { forbidden_fields: forbiddenFields }),
    },
    version: optionalText(value.version, 'SCHEMA 声明的 version') ?? DEFAULT_VERIFIER_VERSIONS.SCHEMA,
  }
}

function parseSource(value: Record<string, unknown>): SourceVerifierDeclaration {
  const minSources = requireInteger(value.min_sources, 'SOURCE 声明的 min_sources')
  if (minSources < 1) invalid(`SOURCE 声明的 min_sources 必须 ≥ 1，收到 ${minSources}`)
  return {
    type: 'SOURCE',
    min_sources: minSources,
    require_local_pointers:
      optionalBoolean(value.require_local_pointers, 'SOURCE 声明的 require_local_pointers') ?? true,
    version: optionalText(value.version, 'SOURCE 声明的 version') ?? DEFAULT_VERIFIER_VERSIONS.SOURCE,
  }
}

function parseCustom(value: Record<string, unknown>): CustomVerifierDeclaration {
  const plugin = requireText(value.plugin, 'CUSTOM 声明的 plugin')
  const params = value.params === undefined || value.params === null ? {} : requireObject(value.params, 'CUSTOM 声明的 params')
  return {
    type: 'CUSTOM',
    plugin,
    params,
    version: optionalText(value.version, 'CUSTOM 声明的 version') ?? DEFAULT_VERIFIER_VERSIONS.CUSTOM,
  }
}

function parseHuman(value: Record<string, unknown>): HumanVerifierDeclaration {
  return {
    type: 'HUMAN',
    question: requireText(value.question, 'HUMAN 声明的 question'),
    acceptance_items: requireStringArray(value.acceptance_items, 'HUMAN 声明的 acceptance_items'),
    version: optionalText(value.version, 'HUMAN 声明的 version') ?? DEFAULT_VERIFIER_VERSIONS.HUMAN,
  }
}

/**
 * 校验并归一一份验证器声明（宽松输入 → 固定形状 + 显式默认值）。
 * 不合法直接抛 `DomainError(EXIT_INVALID_COMMAND)`——声明来自模型提议，属于不可信输入。
 */
export function normalizeVerifierDeclaration(value: unknown): VerifierDeclaration {
  const record = requireObject(value, '验证器声明')
  const rawType = String(record.type ?? '').toUpperCase()
  if (!(VERIFIER_TYPES as readonly string[]).includes(rawType)) {
    invalid(`验证器声明的 type 取值 ${JSON.stringify(record.type)} 不在 ${VERIFIER_TYPES.join(' / ')} 内`)
  }
  switch (rawType as VerifierType) {
    case 'COMMAND':
      return parseCommand(record)
    case 'SCHEMA':
      return parseSchema(record)
    case 'SOURCE':
      return parseSource(record)
    case 'CUSTOM':
      return parseCustom(record)
    case 'HUMAN':
      return parseHuman(record)
  }
}

/** 声明类型（不关心其余字段时用；同样走规范化，非法声明照样拒）。 */
export function verifierTypeOf(value: unknown): VerifierType {
  return normalizeVerifierDeclaration(value).type
}

// ───────────────────────── 规范化 JSON 与哈希（D4） ─────────────────────────

/**
 * 确定性 JSON：对象键**递归排序**、`undefined` 键丢弃、数组顺序保持。
 *
 * 为什么不是 `JSON.stringify` 直接来：JS 对象键序在内存里是插入序，
 * 同一份声明从 JSON 文本读进来（`cwd` 在前）与从代码构造（`version` 在前）会得到两个哈希。
 * 门禁的匹配键必须是「语义相同 → 哈希相同」。
 */
export function canonicalJsonText(value: unknown): string {
  const build = (current: unknown): string => {
    if (current === null) return 'null'
    if (current === undefined) return 'null'
    if (Array.isArray(current)) return `[${current.map(build).join(',')}]`
    switch (typeof current) {
      case 'string':
      case 'boolean':
        return JSON.stringify(current)
      case 'number':
        if (!Number.isFinite(current)) invalid(`规范化 JSON 不支持非有限数字（${String(current)}）`)
        return JSON.stringify(current)
      case 'object': {
        const record = current as Record<string, unknown>
        const keys = Object.keys(record)
          .filter((key) => record[key] !== undefined)
          .sort()
        return `{${keys.map((key) => `${JSON.stringify(key)}:${build(record[key])}`).join(',')}}`
      }
      default:
        invalid(`规范化 JSON 不支持 ${typeof current} 类型的值`)
    }
  }
  return build(value)
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export function verifierDeclarationHash(declaration: unknown): string {
  return sha256Hex(canonicalJsonText(normalizeVerifierDeclaration(declaration)))
}

/**
 * CUSTOM 验证器参数的哈希（只进证据，不是门禁键）：同一套规范化，避免「参数没变却看起来变了」。
 */
export function verifierParamsHash(params: unknown): string {
  return sha256Hex(canonicalJsonText(params ?? {}))
}
