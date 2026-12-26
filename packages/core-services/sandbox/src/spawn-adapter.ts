import { EventEmitter } from 'node:events'
import type { ActionKind, AutonomyPolicyId } from './authorization.ts'
import type { AuditRecord, SandboxExecutor, SandboxRunRequest } from './executor.ts'
import type { ResourceLimits } from './resource-limits.ts'
import type { PathBoundary } from './seatbelt.ts'


export interface SandboxSpawnedLike {
  stdout: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown } | null
  stderr: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown } | null
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'close', listener: (code: number | null, signal: string | null) => void): unknown
  kill(signal?: NodeJS.Signals | string): boolean
}

export type SandboxSpawnFn = (
  command: string,
  args: string[],
  options: { cwd?: string },
) => SandboxSpawnedLike

export interface SandboxSpawnDefaults {
  policy: AutonomyPolicyId | (() => AutonomyPolicyId)
  boundary: PathBoundary
  timeoutMs?: number
  resourceLimits?: ResourceLimits
  findAuthorization?: SandboxRunRequest['findAuthorization']
  tool?: string
  action?: ActionKind
  resource?: string
  paramDigest?: string
  env?: Record<string, string>
  onAudit?: (audit: AuditRecord) => void
}

/** 被拒命令的退出码：与 `sh` 的「不能执行」惯例一致，且必然 ≠ expected_exit_code(0)。 */
export const SANDBOX_REJECT_EXIT_CODE = 126

class SandboxedChild extends EventEmitter implements SandboxSpawnedLike {
  readonly stdout = new EventEmitter()
  readonly stderr = new EventEmitter()
  readonly controller = new AbortController()
  private killed = false

  kill(signal?: NodeJS.Signals | string): boolean {
    if (this.killed) return false
    this.killed = true
    // AbortSignal 的 reason 承载信号名：执行器据此 SIGKILL / SIGTERM 子进程。
    this.controller.abort(signal ?? 'SIGTERM')
    return true
  }

  emitData(stream: 'stdout' | 'stderr', text: string): void {
    if (text.length === 0) return
    const target = stream === 'stdout' ? this.stdout : this.stderr
    target.emit('data', text)
  }

  emitClose(code: number | null, signal: string | null): void {
    this.emit('close', code, signal)
  }
}

/**
 * 生成一个 `SpawnImpl`（结构兼容 `@personal/verifiers` 的 `SpawnImpl`）。
 *
 * 输出是**执行结束时一次性回放**的（执行器契约只返回最终结果）：终端实时流式
 * 由未来的 AgentLoop / TERMINAL 通道负责，本适配器不假装能边说边传。
 */
export function createSandboxSpawnImpl(executor: SandboxExecutor, defaults: SandboxSpawnDefaults): SandboxSpawnFn {
  return (command, args, options) => {
    const child = new SandboxedChild()
    const request: SandboxRunRequest = {
      argv: [command, ...args],
      policy: typeof defaults.policy === 'function' ? defaults.policy() : defaults.policy,
      boundary: defaults.boundary,
      abortSignal: child.controller.signal,
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(defaults.timeoutMs === undefined ? {} : { timeoutMs: defaults.timeoutMs }),
      ...(defaults.resourceLimits === undefined ? {} : { resourceLimits: defaults.resourceLimits }),
      ...(defaults.findAuthorization === undefined ? {} : { findAuthorization: defaults.findAuthorization }),
      ...(defaults.tool === undefined ? {} : { tool: defaults.tool }),
      ...(defaults.action === undefined ? {} : { action: defaults.action }),
      ...(defaults.resource === undefined ? {} : { resource: defaults.resource }),
      ...(defaults.paramDigest === undefined ? {} : { paramDigest: defaults.paramDigest }),
      ...(defaults.env === undefined ? {} : { env: defaults.env }),
    }

    void executor
      .run(request)
      .then((result) => {
        if (defaults.onAudit !== undefined) {
          try {
            defaults.onAudit(result.audit)
          } catch {
            // 审计回调失败不改变验证器结果（证据缺一条可事后从 stderr 追，但不伪造成功）。
          }
        }
        if (result.status === 'EXECUTED') {
          child.emitData('stdout', result.stdout)
          child.emitData('stderr', result.stderr)
          child.emitClose(result.exitCode, result.signal)
          return
        }
        const payload: Record<string, unknown> =
          result.status === 'BLOCKED'
            ? { sandbox: 'BLOCKED', rule: result.rule, reason: result.reason }
            : { sandbox: 'NEED_AUTH', reason: result.reason }
        child.emitData('stderr', `${JSON.stringify(payload)}\n`)
        child.emitClose(SANDBOX_REJECT_EXIT_CODE, null)
      })
      .catch((error: unknown) => {
        child.emit('error', error instanceof Error ? error : new Error(String(error)))
        child.emitClose(null, null)
      })

    return child
  }
}
