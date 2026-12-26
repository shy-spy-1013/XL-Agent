import { DomainError, DomainIntegrityError } from './errors.ts'


// ───────────────────────── 问题类型 ─────────────────────────

export const QUESTION_KINDS = ['SINGLE_CHOICE', 'MULTI_CHOICE', 'FREE_TEXT'] as const
export type QuestionKind = (typeof QUESTION_KINDS)[number]

// ───────────────────────── 生命周期 ─────────────────────────

export const QUESTION_STATUSES = ['OPEN', 'ANSWERED', 'CANCELLED', 'EXPIRED'] as const
export type QuestionStatus = (typeof QUESTION_STATUSES)[number]

// ───────────────────────── 解决来源 ─────────────────────────

/**
 * 解决来源：谁把这个问题的答案定下来的。
 * - `USER`：用户回答（`/answer` 或任何显式输入）；
 * - `TIMEOUT_RECOMMENDED`：超时按推荐项继续（**系统决策**，界面必须明示）；
 * - `SYSTEM`：系统取消 / 纯过期（EXPIRE_ONLY、CANCEL_STEP、`question.cancel`）。
 */
export const RESOLUTION_SOURCES = ['USER', 'TIMEOUT_RECOMMENDED', 'SYSTEM'] as const
export type ResolutionSource = (typeof RESOLUTION_SOURCES)[number]

// ───────────────────────── 超时动作 ─────────────────────────

export const TIMEOUT_ACTIONS = ['CONTINUE_RECOMMENDED', 'EXPIRE_ONLY', 'CANCEL_STEP'] as const
export type TimeoutAction = (typeof TIMEOUT_ACTIONS)[number]


/**
 * 提问风险两档（用户 2026-11-01 批准的 A2）：
 * - `NORMAL`：普通业务分支，允许 `CONTINUE_RECOMMENDED`（到期按推荐项继续）；
 * - `HIGH`：高风险 / 不可逆 / 需授权类决策，**禁止超时自动选择**——到期只允许
 *   `EXPIRE_ONLY` 或 `CANCEL_STEP`，绝不替用户按推荐项拍板。
 *
 * 为什么风险是**问题行上的字段**而不是提示词约定：模型可能忘记写「高风险必须 EXPIRE_ONLY」，
 * 而超时自动推进一旦发生就不可撤销；只有落成数据、由域层在 `question.ask` 与
 * `question.resolve_expired` 两处强制，才真正挡得住。既有库的存量行回填 `NORMAL`
 * （schema v16→v17，迁移只补列、不改历史事实）。
 */
export const QUESTION_RISKS = ['NORMAL', 'HIGH'] as const
export type QuestionRisk = (typeof QUESTION_RISKS)[number]

/** HIGH 风险**唯一**允许的到期动作（自动选择推荐项被排除在外）。 */
export const HIGH_RISK_TIMEOUT_ACTIONS: readonly TimeoutAction[] = ['EXPIRE_ONLY', 'CANCEL_STEP']

// ───────────────────────── 判定（参数侧：大小写不敏感归一） ─────────────────────────

function isEnum<T extends string>(values: readonly T[], raw: unknown): raw is T {
  return typeof raw === 'string' && (values as readonly string[]).includes(raw.toUpperCase())
}

export function isQuestionKind(value: unknown): value is QuestionKind {
  return isEnum(QUESTION_KINDS, value)
}

export function isQuestionStatus(value: unknown): value is QuestionStatus {
  return isEnum(QUESTION_STATUSES, value)
}

export function isResolutionSource(value: unknown): value is ResolutionSource {
  return isEnum(RESOLUTION_SOURCES, value)
}

export function isTimeoutAction(value: unknown): value is TimeoutAction {
  return isEnum(TIMEOUT_ACTIONS, value)
}

export function isQuestionRisk(value: unknown): value is QuestionRisk {
  return isEnum(QUESTION_RISKS, value)
}

/** 参数归一：判定通过后统一大写（写库一律大写，读边界再校验一次）。 */
export function normalizeQuestionEnum<T extends string>(value: T): T {
  return String(value).toUpperCase() as T
}

// ───────────────────────── 读边界（库内取值：枚举外 fail loud） ─────────────────────────

function readEnum<T extends string>(values: readonly T[], raw: unknown, what: string): T {
  const upper = String(raw ?? '').toUpperCase()
  if (!(values as readonly string[]).includes(upper)) {
    throw new DomainIntegrityError(`库内 ${what} 取值 ${JSON.stringify(raw)} 不在枚举内（${values.join(' / ')}）`)
  }
  return upper as T
}

export function readQuestionKind(raw: unknown): QuestionKind {
  return readEnum(QUESTION_KINDS, raw, 'user_questions.kind')
}

export function readQuestionStatus(raw: unknown): QuestionStatus {
  return readEnum(QUESTION_STATUSES, raw, 'user_questions.status')
}

export function readResolutionSource(raw: unknown): ResolutionSource {
  return readEnum(RESOLUTION_SOURCES, raw, 'user_questions.resolution_source')
}

export function readTimeoutAction(raw: unknown): TimeoutAction {
  return readEnum(TIMEOUT_ACTIONS, raw, 'user_questions.timeout_action')
}

/** 库内风险等级（同上：取值落在 NORMAL / HIGH 之外说明库被绕过领域层写过）。 */
export function readQuestionRisk(raw: unknown): QuestionRisk {
  return readEnum(QUESTION_RISKS, raw, 'user_questions.risk')
}

/** 参数侧拒绝：问题载荷 / 生命周期违规统一用 `EXIT_QUESTION_INVALID`（照授权码先例）。 */
export function questionInvalid(message: string): DomainError {
  return new DomainError('EXIT_QUESTION_INVALID', message)
}
