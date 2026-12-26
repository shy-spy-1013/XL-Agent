/**
 * 资源限额的**可执行集**（任务卡 A4 / D6）。
 *
 * 诚实边界（实现前实测，2026-10-28，macOS 26.6.2 / Node v25.8.2）：
 * - Node 的 `resourceLimits` 选项是 **Worker** 的，`child_process.spawn` **没有**这个选项；
 *   实测 `spawn(..., { resourceLimits })` 被静默忽略（子进程 `ulimit -u` 仍是系统值）。
 *   所以进程数 / 文件描述符改用 `sh -c 'ulimit …; exec "$@"'` 在子进程内设置 RLIMIT：
 *   - `ulimit -u N` → RLIMIT_NPROC；
 *   - `ulimit -n N` → RLIMIT_NOFILE；
 *   命令本体仍以 argv 数组经 `exec "$@"` 传递，**不经过 shell 解析**（A1 的口径不变）。
 * - 内存：`maxOldGenerationSizeMb` 属 Worker 选项；V8 的 `--max-old-space-size` 只对 Node
 *   子进程有效，对任意命令无效，macOS 的 RLIMIT_AS 又有已知坑 → **声明为未覆盖**，
 *   由 `unsupported` 如实上报，不伪造生效。
 * - 磁盘配额：Seatbelt 无原语 → 未覆盖（写边界 + 时长 + 输出截断兜底）。
 */

/** 请求的限额（全部可选；未给的项不设置）。 */
export interface ResourceLimits {
  /** 子进程可创建的进程数上限（RLIMIT_NPROC，**按用户全局计数**，默认不设置）。 */
  maxProcesses?: number
  /** 打开文件描述符上限（RLIMIT_NOFILE）。 */
  maxFileDescriptors?: number
  maxCpuSeconds?: number
  /** 声明但**不生效**（macOS / spawn 无可靠映射）；保留字段让调用方意图可见。 */
  maxOldGenerationSizeMb?: number
}

/**
 * 默认限额：只限 fd（1024 足够常规命令，又能挡住 fd 泄漏洪峰）。
 *
 * 为什么不默认限进程数：RLIMIT_NPROC 在 macOS 上按**整个用户**计数
 * （本机默认 `ulimit -u` = 5333），设一个「看起来合理」的小值会让该用户的**所有**
 * fork 立刻失败（连 node 自己都起不来）。进程数限额因此是**按需显式开启**的，
 * 测试用它证明「受限 env 下 fork 循环真的失败」。
 */
export const DEFAULT_RESOURCE_LIMITS: ResourceLimits = { maxFileDescriptors: 1024 }

/** 单条命令默认执行时长（毫秒）。 */
export const DEFAULT_TIMEOUT_MS = 30_000

/** 单路输出保留上限（字节）；超出部分丢弃并标 `truncated`。 */
export const MAX_OUTPUT_BYTES = 64 * 1024

export interface WrappedCommand {
  /** 实际要 spawn 的 argv（可能被 ulimit 包装层包住）。 */
  argv: string[]
  /** 未能生效的限额名（调用方原样进审计 / 报告，不假装成功）。 */
  unsupported: string[]
}

function isPositiveInt(value: number | undefined): value is number {
  return value !== undefined && Number.isInteger(value) && value > 0
}

/**
 * 把 argv 包进限额层。
 *
 * 无任何可生效限额时原样返回（不给每条命令白加一个 shell）。
 * 包装脚本用 `2>/dev/null` 吞掉「设置失败」的噪声（例如请求值高于系统硬上限），
 * 但**不 `set -e`**：限额设不上时命令照跑，实际限额由调用方的审计 / 测试判定。
 */
export function wrapWithResourceLimits(
  argv: readonly string[],
  limits: ResourceLimits | undefined,
  platform: NodeJS.Platform = process.platform,
): WrappedCommand {
  const unsupported: string[] = []
  if (limits === undefined) return { argv: [...argv], unsupported }

  if (limits.maxOldGenerationSizeMb !== undefined) unsupported.push('maxOldGenerationSizeMb')

  const script: string[] = []
  if (isPositiveInt(limits.maxProcesses)) script.push(`ulimit -u ${limits.maxProcesses} 2>/dev/null`)
  if (isPositiveInt(limits.maxFileDescriptors)) script.push(`ulimit -n ${limits.maxFileDescriptors} 2>/dev/null`)
  if (isPositiveInt(limits.maxCpuSeconds)) script.push(`ulimit -t ${limits.maxCpuSeconds} 2>/dev/null`)

  if (script.length === 0) return { argv: [...argv], unsupported }
  /**
   * Windows 没有 `/bin/sh` / `ulimit`：直接透传 argv（不伪造限额），
   * 并把 `ulimit:win32` 写进 unsupported，调用方审计里能如实看到「这一项没生效」。
   */
  if (platform === 'win32') {
    unsupported.push('ulimit:win32')
    return { argv: [...argv], unsupported }
  }
  return {
    argv: ['/bin/sh', '-c', `${script.join('; ')}; exec "$@"`, 'sh', ...argv],
    unsupported,
  }
}

/** 合并默认限额与调用方限额（调用方显式值覆盖默认值）。 */
export function resolveResourceLimits(limits: ResourceLimits | undefined): ResourceLimits {
  return { ...DEFAULT_RESOURCE_LIMITS, ...(limits ?? {}) }
}
