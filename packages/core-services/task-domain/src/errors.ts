/**
 * 任务域错误分类（任务卡 §7 / D7）。
 *
 * 拒绝**不是异常**：领域命令层把可判定的拒绝装进 `{ok:false, error}` 返回，
 * 同时**留痕**一条 `command.rejected` 审计事件（D6）。
 * 只有「库内数据不可信 / 编程错误」才抛异常（{@link DomainIntegrityError}），
 * 因为那种情况调用方重试也没用，必须让人看见。
 */

export type DomainErrorCode =
  | 'EXIT_ILLEGAL_TRANSITION'
  | 'EXIT_STALE_VERSION'
  | 'EXIT_DEPS_UNMET'
  | 'EXIT_NOT_FOUND'
  | 'EXIT_PROTECTED_NODE'
  | 'EXIT_INVALID_COMMAND'
  | 'EXIT_LEASE_HELD'
  | 'EXIT_LEASE_LOST'
  | 'EXIT_VERIFIER_NOT_PASSED'
  | 'EXIT_COMPLETION_INCOMPLETE'
  | 'EXIT_RETRY_UNJUSTIFIED'
  | 'EXIT_GLOBAL_BUDGET_EXCEEDED'
  | 'EXIT_GUARDRAIL_CONFIG_INVALID'
  | 'EXIT_AUTHORIZATION_INVALID'
  | 'EXIT_EXECUTION_APPROVAL_REQUIRED'
  | 'EXIT_QUESTION_INVALID'
  | 'EXIT_CLAIM_REQUIRED'
  | 'EXIT_CLAIM_HELD'
  | 'EXIT_CONFLICT_INVALID'
  | 'EXIT_CONFLICT_ALREADY_RESOLVED'

export class DomainError extends Error {
  readonly code: DomainErrorCode

  constructor(code: DomainErrorCode, message: string) {
    super(message)
    this.name = 'DomainError'
    this.code = code
  }
}

export function isDomainError(error: unknown): error is DomainError {
  return error instanceof DomainError
}

/**
 * 库内数据与领域不变量冲突（例如 status 是枚举外的值、JSON 列坏了）。
 * 这类错误**不**走拒绝留痕：它不是「命令被拒」，而是「库有问题」，必须抛给人看。
 */
export class DomainIntegrityError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DomainIntegrityError'
  }
}
