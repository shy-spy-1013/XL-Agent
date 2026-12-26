import type { Context } from '@deepseek-ai/cordis'
import { FIBER_STATE, fiberStateName, type EntryStateName } from './fiber-state.ts'

/** 启动审计的输入：必需服务清单可配，本切片只有 ['hello']。 */
export interface StartupAuditOptions {
  binName: string
  requiredServices: readonly string[]
  warn?: (line: string) => void
}

/** 一个没跑起来的条目：状态 + 缺什么 / 报什么错。 */
export interface InactiveEntry {
  id: string
  name: string
  state: EntryStateName
  /** PENDING 时缺的服务；其他状态为空。 */
  missing: string[]
  /** FAILED 时的抛错原因；import 没成功时为说明字符串。 */
  error?: unknown
}

/** 必需能力缺失时抛出：消息里同时给「缺谁」和「哪些条目因此没起来」。 */
export class StartupAuditError extends Error {
  readonly missingServices: readonly string[]
  readonly inactive: readonly InactiveEntry[]

  constructor(message: string, missingServices: readonly string[], inactive: readonly InactiveEntry[]) {
    super(message)
    this.name = 'StartupAuditError'
    this.missingServices = missingServices
    this.inactive = inactive
  }
}

// Context.get 的类型要求 keyof Context 字面量；审计拿的是运行期服务名字符串，只能按属性读取。
function hasService(ctx: Context, name: string): boolean {
  return (ctx as unknown as Record<string, unknown>)[name] !== undefined
}

function describe(entry: InactiveEntry): string {
  const detail = entry.state === 'PENDING'
    ? ` (waiting for ${entry.missing.join(', ') || 'unknown'})`
    : entry.error === undefined
      ? ''
      : `: ${entry.error instanceof Error ? entry.error.message : String(entry.error)}`
  return `  ${entry.id} (${entry.name}): ${entry.state}${detail}`
}

/** 收集没进入 ACTIVE 的条目；禁用行不算失败（它缺席会由必需服务检查兜住）。 */
async function collectInactive(ctx: Context): Promise<InactiveEntry[]> {
  const inactive: InactiveEntry[] = []
  for (const entry of ctx.loader.entries()) {
    if (entry.disabled) continue
    const fiber = entry.fiber
    const base = { id: entry.options.id, name: entry.options.name }
    if (fiber === undefined) {
      inactive.push({ ...base, state: 'ABSENT', missing: [], error: 'module did not import' })
      continue
    }
    if (fiber.state === FIBER_STATE.ACTIVE) continue
    if (fiber.state === FIBER_STATE.FAILED) {
      let error: unknown
      try {
        await fiber.await()
      } catch (cause) {
        error = cause
      }
      inactive.push({ ...base, state: fiberStateName(fiber.state), missing: [], error })
      continue
    }
    const missing = fiber.state === FIBER_STATE.PENDING
      ? Object.keys(fiber.inject).filter((service) => !hasService(ctx, service))
      : []
    inactive.push({ ...base, state: fiberStateName(fiber.state), missing })
  }
  return inactive
}

/**
 * 两档 fail loud：
 * - 必需服务缺失 → 抛 {@link StartupAuditError}（谁缺、哪些条目在等 / 失败，逐条可读）；
 * - 只有可选条目失败 → warn 后继续，进程不退，状态在组合树里可见。
 * 只读 Loader 的公开面（entries / entry.options / fiber.state / fiber.inject），不碰内部字段。
 */
export async function auditComposition(ctx: Context, options: StartupAuditOptions): Promise<void> {
  const warn = options.warn ?? ((line: string) => void process.stderr.write(line))
  const inactive = await collectInactive(ctx)
  const missingServices = options.requiredServices.filter((service) => !hasService(ctx, service))

  if (missingServices.length > 0) {
    const lines = [
      `${options.binName}: startup failed: missing required service${missingServices.length === 1 ? '' : 's'}: ${missingServices.join(', ')}`,
      `required services: ${options.requiredServices.join(', ') || '(none)'}`,
    ]
    if (inactive.length > 0) {
      lines.push(`inactive entries (${inactive.length}):`, ...inactive.map(describe))
    }
    throw new StartupAuditError(lines.join('\n'), missingServices, inactive)
  }

  if (inactive.length > 0) {
    const noun = inactive.length === 1 ? 'entry' : 'entries'
    warn(`${options.binName}: warning: ${inactive.length} optional ${noun} did not activate\n${inactive.map(describe).join('\n')}\n`)
  }
}
