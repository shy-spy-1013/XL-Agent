import { spawn as nodeSpawn } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import { access, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path'
import {
  authorizationParamDigest,
  decideAction,
  matchesAuthorization,
  type ActionKind,
  type AuthorizationRecord,
  type AuthorizationRequest,
  type AutonomyPolicyId,
} from './authorization.ts'
import { classifyCommand } from './blacklist.ts'
import {
  DEFAULT_TIMEOUT_MS,
  MAX_OUTPUT_BYTES,
  resolveResourceLimits,
  wrapWithResourceLimits,
  type ResourceLimits,
} from './resource-limits.ts'
import { buildSeatbeltProfile, type PathBoundary } from './seatbelt.ts'

/**
 * 沙箱执行器：**有 I/O、不落库**（任务卡 §7.4 / D5）。
 *
 * 执行序（只此一条，被拒路径也走完审计）：
 *   黑名单 → 授权裁决（含一次性放权匹配）→ profile 生成 → spawn → 超时 / 限额 / 输出截断
 * 结果里的 `audit` 是**全部命令**（含被拒的）的结构化审计；持久化归调用方
 * （A9 / A12：本模块不 import persistence）。
 *
 * fail-closed 边界（任务卡 §8）：
 * - darwin 且 sandbox-exec 缺失 → NEED_AUTH（不静默无沙箱执行）；
 * - Linux / Windows 没有 Seatbelt 时**不拒绝执行**：改为「黑名单 + 严格 realpath 工作区边界 +
 *   限额（Windows 无 ulimit，如实上报）+ 净化环境」，并在审计 `unsupportedLimits` 里诚实记录
 *   `os-sandbox:linux-no-seatbelt` / `os-sandbox:win32-no-seatbelt`；
 * - 其它平台 / 边界路径 realpath 失败 → NEED_AUTH（按越界保守处理）；
 * - 黑名单硬阻断在授权之前，**授权记录不能覆盖**。
 */

/** 子进程最小结构（只取本文件用到的成员，测试可注入假实现）。 */
export interface SandboxSpawnedProcess {
  stdout: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown } | null
  stderr: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown } | null
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'close', listener: (code: number | null, signal: string | null) => void): unknown
  kill(signal?: NodeJS.Signals | string): boolean
  /** 进程组 id（detached 起进程组时等于 pid）；缺省表示没有进程组信息。 */
  pid?: number
}

export type SandboxSpawn = (
  command: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string> },
) => SandboxSpawnedProcess

export const defaultSandboxSpawn: SandboxSpawn = (command, args, options) =>
  nodeSpawn(command, args, {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.env === undefined ? {} : { env: options.env }),
    // stdin 关闭：命令不该等待交互输入（等不到就挂住，那会变成超时失败）。
    stdio: ['ignore', 'pipe', 'pipe'],
    // P3（与 delegate-acp 同口径）：独立进程组，取消/超时时整组终止。
    // 只杀直接子进程会把孙进程留成孤儿（sandbox-exec 被杀的经典残留）。
    detached: process.platform !== 'win32',
  }) as unknown as SandboxSpawnedProcess

/** 审计里的决策路径（一眼看出命令走到了哪一步）。 */
export type AuditDecisionPath =
  | 'blacklist'
  | 'policy_deny'
  | 'policy_need_auth'
  | 'authorization'
  | 'sandbox_unavailable'
  | 'execution'
  /**
   * Skill 白名单（schema v26）：执行的是白名单 Skill 声明的 `scripts/` 文件，
   * 只豁免「逐次执行授权」，黑名单 / 沙箱边界 / 限额照旧。
   */
  | 'skill-whitelist'

/** 全部命令的结构化审计（A12：本模块只产出，不落库）。 */
export interface AuditRecord {
  argv: string[]
  cwd: string | null
  verdict: 'EXECUTED' | 'BLOCKED' | 'NEED_AUTH'
  rule?: string
  /** 实际使用的动作类别（显式声明或从 argv 推断，见 {@link inferAction}）。 */
  action?: ActionKind
  /** 授权命中放行时：凭的是哪条授权记录（审计要能回答「这次放行凭哪张票」）。 */
  authorization_id?: string
  startedAt: number
  durationMs?: number
  exitCode?: number | null
  decisionPath: AuditDecisionPath
  /** 请求了但**未生效**的限额（诚实上报，不伪造）。 */
  unsupportedLimits?: string[]
  execution_node?: string
}

export type SandboxRunResult =
  | {
      status: 'EXECUTED'
      exitCode: number | null
      signal: string | null
      stdout: string
      stderr: string
      truncated: boolean
      durationMs: number
      audit: AuditRecord
    }
  | { status: 'BLOCKED'; rule: string; reason: string; audit: AuditRecord }
  | { status: 'NEED_AUTH'; reason: string; audit: AuditRecord }

export interface SandboxRunRequest {
  argv: readonly string[]
  cwd?: string
  policy: AutonomyPolicyId
  boundary: PathBoundary
  timeoutMs?: number
  resourceLimits?: ResourceLimits
  /** 一次性放权查询（executor 只读匹配，**不**标记 used_at——消费由调用方落库）。 */
  findAuthorization?: (
    lookup: AuthorizationRequest,
  ) => AuthorizationRecord | null | undefined | Promise<AuthorizationRecord | null | undefined>
  /** 授权绑定维度（缺省：tool='bash'、action='execute'、resource=解析后的 cwd）。 */
  tool?: string
  action?: ActionKind
  resource?: string
  paramDigest?: string
  stepId?: string | null
  runId?: string | null
  /** 调用方显式附加的最小环境（A11：秘密不进默认 env）。 */
  env?: Record<string, string>
  readPaths?: readonly string[]
  skillWhitelist?: { skillId: string; scriptPath: string }
  remoteAuthorization?: { grantedAt: number; grantId?: string; nodeId?: string }
  /** 取消信号（SpawnImpl 适配器的 kill 透传落点）。 */
  abortSignal?: AbortSignal
  onOutput?: (stream: 'stdout' | 'stderr', chunk: string) => void
}

export interface SandboxExecutor {
  run(request: SandboxRunRequest): Promise<SandboxRunResult>
}

export interface SandboxExecutorDeps {
  spawn?: SandboxSpawn
  realpath?: (path: string) => Promise<string>
  exists?: (path: string) => Promise<boolean>
  platform?: NodeJS.Platform
  sandboxExecPath?: string
  homeDir?: string
  nodeDirs?: readonly string[]
  /** 审计用墙钟（毫秒）。 */
  now?: () => number
  /** 单调时钟（毫秒）：耗时不受系统时间调整影响。 */
  monotonic?: () => number
  /** 环境来源（默认 process.env；测试可给固定快照）。 */
  env?: NodeJS.ProcessEnv
}

/** A11：子进程默认只继承这几项（NODE_PATH 属解释器必要项），秘密不进 env。 */
const ENV_WHITELIST = ['HOME', 'TMPDIR', 'NODE_PATH'] as const

/** Windows 运行必需的系统变量（不继承这些，node / 系统命令起不来）。 */
const WINDOWS_ENV_WHITELIST = ['SystemRoot', 'SystemDrive', 'TEMP', 'TMP', 'USERPROFILE', 'COMSPEC', 'PATHEXT'] as const

export const DEFAULT_SANDBOX_PATH = '/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin:/opt/local/bin'

async function defaultExists(path: string): Promise<boolean> {
  try {
    await access(path, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * 授权范围的路径解析：绝对路径优先；相对路径按本次 cwd 解析。
 * realpath 失败时保留原路径（授权目标可能还不存在——例如「允许创建这个文件」）。
 */
async function resolveGrantPath(
  resource: string,
  cwd: string,
  realpathImpl: (path: string) => Promise<string>,
): Promise<string> {
  const absolute = isAbsolute(resource) ? resource : resolve(cwd, resource)
  try {
    return await realpathImpl(absolute)
  } catch {
    return absolute
  }
}

/**
 * abort 原因 → 审计 / 结果里的信号名（`user` 这类非信号原因统一记为 SIGTERM）。
 * 抽成函数：spawn 前预检与运行中打断必须同一口径。
 */
export function abortSignalName(signal: AbortSignal | undefined): string {
  const raw = signal?.reason
  return typeof raw === 'string' && /^SIG[A-Z0-9]+$/u.test(raw) ? raw : 'SIGTERM'
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function inferAction(argv: readonly string[]): 'delete' | undefined {
  const first = argv[0]
  if (first === undefined) return undefined
  const base = basename(first)
  return base === 'rm' || base === 'rmdir' ? 'delete' : undefined
}

const ACTION_RANK: Record<ActionKind, number> = {
  read: 0,
  network_read: 1,
  write: 1,
  execute: 2,
  network: 2,
  network_write: 2,
  network_download: 2,
  delete: 3,
  secret: 3,
  escalate: 4,
}

export function liftAction(declared: ActionKind | undefined, inferred: ActionKind | undefined): ActionKind {
  if (declared === undefined) return inferred ?? 'execute'
  if (inferred === undefined) return declared
  return ACTION_RANK[inferred] > ACTION_RANK[declared] ? inferred : declared
}

export function createSandboxExecutor(deps: SandboxExecutorDeps = {}): SandboxExecutor {
  const spawnImpl = deps.spawn ?? defaultSandboxSpawn
  const realpathImpl = deps.realpath ?? realpath
  const existsImpl = deps.exists ?? defaultExists
  const platform = deps.platform ?? process.platform
  const sandboxExecPath = deps.sandboxExecPath ?? '/usr/bin/sandbox-exec'
  const homeDir = deps.homeDir ?? homedir()
  const nodeDirs = deps.nodeDirs ?? [dirname(process.execPath)]
  const now = deps.now ?? Date.now
  const monotonic = deps.monotonic ?? (() => Number(process.hrtime.bigint() / 1_000_000n))
  const baseEnv = deps.env ?? process.env

  return {
    async run(request: SandboxRunRequest): Promise<SandboxRunResult> {
      const startedAt = now()
      const argv = [...request.argv]
      const rawCwd = request.cwd ?? null
      const baseAudit = { argv, cwd: rawCwd, startedAt }

      // 1. 黑名单：在授权之前，且不可被授权覆盖。
      if (argv.length === 0) {
        return {
          status: 'BLOCKED',
          rule: 'empty-command',
          reason: '空命令：没有可执行的 argv[0]',
          audit: { ...baseAudit, verdict: 'BLOCKED', rule: 'empty-command', decisionPath: 'blacklist' },
        }
      }
      const verdict = classifyCommand(argv, { homeDir })
      if (verdict.kind === 'BLOCKED') {
        return {
          status: 'BLOCKED',
          rule: verdict.rule,
          reason: verdict.reason,
          audit: { ...baseAudit, verdict: 'BLOCKED', rule: verdict.rule, decisionPath: 'blacklist' },
        }
      }

      // 2. 路径边界：realpath 后比较（D4）；解析失败按越界保守处理。
      let workspaceRoots: string[]
      let projectDirs: string[]
      try {
        workspaceRoots = []
        for (const root of request.boundary.workspaceRoots) workspaceRoots.push(await realpathImpl(root))
        projectDirs = []
        for (const dir of request.boundary.projectDirs) projectDirs.push(await realpathImpl(dir))
      } catch (error) {
        return {
          status: 'NEED_AUTH',
          reason: `边界路径不可解析（按越界保守处理）：${errorText(error)}`,
          audit: { ...baseAudit, verdict: 'NEED_AUTH', decisionPath: 'policy_need_auth' },
        }
      }
      const allRoots = [...workspaceRoots, ...projectDirs]
      if (allRoots.length === 0) {
        return {
          status: 'NEED_AUTH',
          reason: '没有可用的工作区边界：拒绝在任何预设下无边界执行命令',
          audit: { ...baseAudit, verdict: 'NEED_AUTH', decisionPath: 'policy_need_auth' },
        }
      }

      let resolvedCwd: string
      try {
        resolvedCwd = await realpathImpl(rawCwd ?? allRoots[0])
      } catch (error) {
        return {
          status: 'NEED_AUTH',
          reason: `工作目录不可解析（按越界保守处理）：${errorText(error)}`,
          audit: { ...baseAudit, verdict: 'NEED_AUTH', decisionPath: 'policy_need_auth' },
        }
      }
      const insideBoundary = allRoots.some((root) => isInside(root, resolvedCwd))

      // 3. 授权裁决（四档预设 × 动作）+ 确认门 + 越界，三者合成一个「需授权原因」。
      //    动作类别：显式声明优先；没声明时靠 argv 推断（rm / rmdir → delete，见 inferAction）。
      const action = liftAction(request.action, inferAction(argv))
      const resource = request.resource ?? resolvedCwd
      const paramDigest = request.paramDigest ?? authorizationParamDigest(argv)
      const decision = decideAction(request.policy, action, resource)
      if (decision.kind === 'DENY') {
        return {
          status: 'BLOCKED',
          rule: 'policy-deny',
          reason: decision.reason,
          audit: { ...baseAudit, verdict: 'BLOCKED', rule: 'policy-deny', decisionPath: 'policy_deny' },
        }
      }

      /**
       * Skill 白名单（v26）：只对 `execute` 动作豁免**逐次授权**。
       *
       * 刻意不豁免：黑名单（更早的硬阻断）、CONFIRM（sudo / dd / killall 等确认门）、
       * 越界 / 网络写入 / 秘密读取（都进 reasons 的其余分支）、沙箱 profile、限额。
       * 也就是说「白名单 = 授权层豁免，不是沙箱层豁免」。
       */
      const skillWhitelistExecution = request.skillWhitelist !== undefined && action === 'execute'
      /**
       * 多终端执行网格：云端大脑已在派发前完成授权裁决（含一次性授权匹配）。
       * 终端只跳过「策略 / 确认门」原因；黑名单（更早）、边界（下面仍检查）、
       * 沙箱 profile 与限额照旧——远端不能借这条通道越界或绕过 OS 边界。
       */
      const remoteAuthorized = request.remoteAuthorization !== undefined

      const reasons: string[] = []
      if (verdict.kind === 'CONFIRM' && !remoteAuthorized) reasons.push(verdict.reason)
      if (decision.kind === 'NEED_AUTH' && !skillWhitelistExecution && !remoteAuthorized) reasons.push(decision.reason)
      if (!insideBoundary) {
        reasons.push(`越界：工作目录 ${resolvedCwd} 不在工作区边界内（${allRoots.join(', ')}）`)
      }
      // 调用方声明的文件目标（read / write / delete）也要过边界：
      // 「工作区外读需授权、写需授权」不能只靠 cwd 判断（命令可以在工作区内跑、写别处）。
      if ((action === 'read' || action === 'write' || action === 'delete') && isAbsolute(resource)) {
        const resolvedResource = await resolveGrantPath(resource, resolvedCwd, realpathImpl)
        if (!allRoots.some((root) => isInside(root, resolvedResource))) {
          reasons.push(`越界：目标 ${resolvedResource} 不在工作区边界内（${allRoots.join(', ')}）`)
        }
      }

      let authorized = false
      let granted: AuthorizationRecord | undefined
      if (reasons.length > 0) {
        const lookup: AuthorizationRequest = {
          tool: request.tool ?? 'bash',
          action,
          resource,
          paramDigest,
          now: now(),
          ...(request.stepId === undefined ? {} : { stepId: request.stepId }),
          ...(request.runId === undefined ? {} : { runId: request.runId }),
        }
        const record = await request.findAuthorization?.(lookup)
        if (record === undefined || record === null || !matchesAuthorization(record, lookup)) {
          return {
            status: 'NEED_AUTH',
            reason: reasons.join('；'),
            audit: {
              ...baseAudit,
              cwd: resolvedCwd,
              verdict: 'NEED_AUTH',
              action,
              ...(verdict.kind === 'CONFIRM' ? { rule: verdict.rule } : {}),
              decisionPath: 'policy_need_auth',
            },
          }
        }
        authorized = true
        granted = record
      }

      const grantedReadPaths: string[] = []
      for (const path of request.readPaths ?? []) {
        grantedReadPaths.push(await resolveGrantPath(path, resolvedCwd, realpathImpl))
      }
      const grantedWritePaths: string[] = []
      if (granted !== undefined) {
        const grantPath = await resolveGrantPath(granted.resource, resolvedCwd, realpathImpl)
        if (action === 'read') grantedReadPaths.push(grantPath)
        else if (action === 'write' || action === 'delete' || action === 'execute') {
          grantedWritePaths.push(grantPath)
        }
      }

      // 4. profile：darwin 走 Seatbelt；Linux / Windows 用黑名单 + 边界 + 限额兜底并诚实上报。
      //    FULL_ACCESS 直跑（这是用户显式选择的最高自主权；Worker 端会强制钳位，远端无法开启）。
      const profile = buildSeatbeltProfile(
        request.policy,
        { workspaceRoots, projectDirs },
        { homeDir, nodeDirs, grantedReadPaths, grantedWritePaths },
      )
      let unavailableOsSandbox: string | null = null
      if (!profile.fullAccess) {
        if (platform === 'darwin') {
          if (!(await existsImpl(sandboxExecPath))) {
            return {
              status: 'NEED_AUTH',
              reason: `沙箱不可用（${platform} / ${sandboxExecPath}）：拒绝在无 OS 文件边界的情况下执行命令`,
              audit: { ...baseAudit, cwd: resolvedCwd, verdict: 'NEED_AUTH', decisionPath: 'sandbox_unavailable' },
            }
          }
        } else if (platform === 'linux') {
          unavailableOsSandbox = 'os-sandbox:linux-no-seatbelt'
        } else if (platform === 'win32') {
          unavailableOsSandbox = 'os-sandbox:win32-no-seatbelt'
        } else {
          return {
            status: 'NEED_AUTH',
            reason: `沙箱不可用（${platform} / ${sandboxExecPath}）：拒绝在无 OS 文件边界的情况下执行命令`,
            audit: { ...baseAudit, cwd: resolvedCwd, verdict: 'NEED_AUTH', decisionPath: 'sandbox_unavailable' },
          }
        }
      }

      const command =
        profile.fullAccess || platform !== 'darwin' ? argv : [sandboxExecPath, '-p', profile.sbpl, ...argv]

      // 5. 限额（fd 默认限；进程数按需显式开启）+ 环境净化。
      const limits = resolveResourceLimits(request.resourceLimits)
      const wrapped = wrapWithResourceLimits(command, limits, platform)
      const env: Record<string, string> = {}
      for (const key of ENV_WHITELIST) {
        const value = baseEnv[key]
        if (value !== undefined) env[key] = value
      }
      if (platform === 'win32') {
        for (const key of WINDOWS_ENV_WHITELIST) {
          const value = baseEnv[key]
          if (value !== undefined) env[key] = value
        }
      }
      // PATH 不继承父进程：固定可信目录（A1）+ Node 解释器目录（保证 node 命令可用）；
      // 调用方显式给 PATH 时才覆盖（测试 / 特殊部署）。Windows 保留系统 PATH（原生命令依赖它）。
      const defaultPath = platform === 'win32'
        ? (baseEnv.PATH ?? baseEnv.Path ?? '')
        : [DEFAULT_SANDBOX_PATH, ...nodeDirs].join(':')
      env.PATH = request.env?.PATH ?? defaultPath
      for (const [key, value] of Object.entries(request.env ?? {})) {
        if (key === 'PATH') continue
        env[key] = value
      }
      const unsupportedLimits = [
        ...wrapped.unsupported,
        ...(unavailableOsSandbox === null ? [] : [unavailableOsSandbox]),
      ]

      const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS
      const startedMono = monotonic()
      const executionDecisionPath = authorized
        ? 'authorization'
        : remoteAuthorized && request.remoteAuthorization?.grantId !== undefined
          ? 'authorization'
          : skillWhitelistExecution
            ? 'skill-whitelist'
            : 'execution'

      if (request.abortSignal?.aborted === true) {
        const durationMs = monotonic() - startedMono
        return {
          status: 'EXECUTED',
          exitCode: null,
          signal: abortSignalName(request.abortSignal),
          stdout: '',
          stderr: '',
          truncated: false,
          durationMs,
          audit: {
            argv,
            cwd: resolvedCwd,
            verdict: 'EXECUTED',
            action,
            startedAt,
            durationMs,
            exitCode: null,
            ...(granted === undefined ? {} : { authorization_id: granted.id }),
            ...(granted !== undefined || request.remoteAuthorization?.grantId === undefined
              ? {}
              : { authorization_id: request.remoteAuthorization.grantId }),
            decisionPath: executionDecisionPath,
            ...(unsupportedLimits.length === 0 ? {} : { unsupportedLimits }),
          },
        }
      }

      return await new Promise<SandboxRunResult>((resolve) => {
        let stdout = Buffer.alloc(0)
        let stderr = Buffer.alloc(0)
        let truncated = false
        let settled = false
        let timedOut = false
        let abortedSignal: string | null = null
        let timer: NodeJS.Timeout | undefined
        let onAbort: () => void = () => {}

        const finish = (exitCode: number | null, signal: string | null, spawnError?: Error): void => {
          if (settled) return
          settled = true
          if (timer !== undefined) clearTimeout(timer)
          request.abortSignal?.removeEventListener('abort', onAbort)
          const durationMs = monotonic() - startedMono
          let stderrText = stderr.toString('utf8')
          if (spawnError !== undefined) {
            stderrText = `${stderrText}${stderrText.length === 0 ? '' : '\n'}spawn 失败：${spawnError.message}`
          }
          const finalSignal = spawnError !== undefined ? null : (abortedSignal ?? signal)
          resolve({
            status: 'EXECUTED',
            exitCode: spawnError !== undefined ? null : exitCode,
            signal: finalSignal,
            stdout: stdout.toString('utf8'),
            stderr: stderrText,
            truncated: truncated || timedOut,
            durationMs,
            audit: {
              argv,
              cwd: resolvedCwd,
              verdict: 'EXECUTED',
              action,
              startedAt,
              durationMs,
              exitCode: spawnError !== undefined ? null : exitCode,
              ...(granted === undefined ? {} : { authorization_id: granted.id }),
              ...(granted !== undefined || request.remoteAuthorization?.grantId === undefined
                ? {}
                : { authorization_id: request.remoteAuthorization.grantId }),
              // 授权命中优先（真实凭票放行要可追溯）；否则白名单执行单独一条路径。
              decisionPath: executionDecisionPath,
              ...(unsupportedLimits.length === 0 ? {} : { unsupportedLimits }),            },
          })
        }

        const capture = (chunk: Buffer | string, stream: 'stdout' | 'stderr'): void => {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
          if (request.onOutput !== undefined) {
            try {
              request.onOutput(stream, buffer.toString('utf8'))
            } catch {
              // 落盘失败只丢全文通道，预览与审计照常。
            }
          }
          const current = stream === 'stdout' ? stdout : stderr
          if (current.length >= MAX_OUTPUT_BYTES) {
            truncated = true
            return
          }
          const room = MAX_OUTPUT_BYTES - current.length
          const kept = buffer.subarray(0, room)
          if (kept.length < buffer.length) truncated = true
          if (stream === 'stdout') stdout = Buffer.concat([stdout, kept])
          else stderr = Buffer.concat([stderr, kept])
        }

        const child = (() => {
          try {
            return spawnImpl(wrapped.argv[0] as string, wrapped.argv.slice(1), { cwd: resolvedCwd, env })
          } catch (error) {
            return { spawnError: error }
          }
        })()

        if ('spawnError' in child) {
          const error = child.spawnError
          finish(null, null, error instanceof Error ? error : new Error(String(error)))
          return
        }

        /**
         * 终止整棵子进程树（P3）：detached spawn 后子进程是进程组 leader，
         * `kill(-pid)` 连孙进程一起收；没有 pid（测试注入的假 spawn）退回直接 kill。
         * 与 delegate-acp 的 `kill(-child.pid)` 同一口径。
         */
        const killTree = (signal: NodeJS.Signals): void => {
          const pid = child.pid
          if (pid !== undefined && process.platform !== 'win32') {
            try {
              process.kill(-pid, signal)
              return
            } catch {
              // 进程组已不存在（或假 spawn 没有真实 pid）：退回直接 kill。
            }
          }
          try {
            child.kill(signal)
          } catch {
            // 进程已退出：close 事件会收尾。
          }
        }

        timer = setTimeout(() => {
          timedOut = true
          killTree('SIGKILL')
        }, timeoutMs)
        // 计时器不应让进程多存活（Node 会自行管理，但显式 unref 更干净）。
        if (typeof timer.unref === 'function') timer.unref()

        const onAbortImpl = (): void => {
          // 旧实现直接 `kill('user')` → Node 抛错被吞 → 子进程根本不退出（打断后挂到超时）。
          abortedSignal = abortSignalName(request.abortSignal)
          killTree(abortedSignal as NodeJS.Signals)
        }
        onAbort = onAbortImpl
        request.abortSignal?.addEventListener('abort', onAbortImpl, { once: true })
        // 窗口里打断）——addEventListener 不会补发，必须显式补一次，否则命令照跑（长命令会
        // 一直挂到超时）。
        if (request.abortSignal?.aborted === true) onAbortImpl()

        child.stdout?.on('data', (chunk) => capture(chunk, 'stdout'))
        child.stderr?.on('data', (chunk) => capture(chunk, 'stderr'))
        child.on('error', (error) => finish(null, null, error))
        child.on('close', (code, signal) => finish(code, signal))
      })
    },
  }
}

/** 默认执行器（生产接线用；测试一般不直接用，而是注入 deps）。 */
export const sandboxExecutor = createSandboxExecutor()

export function buildSandboxEnvironment(input: {
  baseEnv: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  nodeDirs?: readonly string[]
  env?: Record<string, string>
}): Record<string, string> {
  const platform = input.platform ?? process.platform
  const nodeDirs = input.nodeDirs ?? [dirname(process.execPath)]
  const env: Record<string, string> = {}
  for (const key of ENV_WHITELIST) {
    const value = input.baseEnv[key]
    if (value !== undefined) env[key] = value
  }
  if (platform === 'win32') {
    for (const key of WINDOWS_ENV_WHITELIST) {
      const value = input.baseEnv[key]
      if (value !== undefined) env[key] = value
    }
  }
  const defaultPath = platform === 'win32'
    ? (input.baseEnv.PATH ?? input.baseEnv.Path ?? '')
    : [DEFAULT_SANDBOX_PATH, ...nodeDirs].join(':')
  env.PATH = input.env?.PATH ?? defaultPath
  for (const [key, value] of Object.entries(input.env ?? {})) {
    if (key === 'PATH') continue
    env[key] = value
  }
  return env
}

export interface SandboxedSpawnPlan {
  /** 真正要 spawn 的 argv（darwin 下可能已被 sandbox-exec / ulimit 包装）。 */
  argv: string[]
  env: Record<string, string>
  /** 未能生效的限额（与执行器审计同口径）。 */
  unsupported: string[]
  /** true = 需要 sandbox-exec（调用方必须先确认二进制存在，否则 fail-closed）。 */
  needsOsSandbox: boolean
  sbpl: string
}

export function planSandboxedSpawn(input: {
  argv: readonly string[]
  policy: AutonomyPolicyId
  boundary: PathBoundary
  platform?: NodeJS.Platform
  baseEnv: NodeJS.ProcessEnv
  homeDir?: string
  nodeDirs?: readonly string[]
  env?: Record<string, string>
  resourceLimits?: ResourceLimits
  sandboxExecPath?: string
}): SandboxedSpawnPlan {
  const platform = input.platform ?? process.platform
  const nodeDirs = input.nodeDirs ?? [dirname(process.execPath)]
  const profile = buildSeatbeltProfile(input.policy, input.boundary, {
    ...(input.homeDir === undefined ? {} : { homeDir: input.homeDir }),
    nodeDirs,
  })
  const needsOsSandbox = !profile.fullAccess && platform === 'darwin'
  const command = profile.fullAccess || platform !== 'darwin'
    ? [...input.argv]
    : [input.sandboxExecPath ?? '/usr/bin/sandbox-exec', '-p', profile.sbpl, ...input.argv]
  const wrapped = wrapWithResourceLimits(command, resolveResourceLimits(input.resourceLimits), platform)
  return {
    argv: wrapped.argv,
    env: buildSandboxEnvironment({
      baseEnv: input.baseEnv,
      platform,
      nodeDirs,
      ...(input.env === undefined ? {} : { env: input.env }),
    }),
    unsupported: wrapped.unsupported,
    needsOsSandbox,
    sbpl: profile.sbpl,
  }
}
