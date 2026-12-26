import type { Context } from './composition.ts'
import type { KeychainStore } from '@personal/sandbox'
import {
  createCredentialChain,
  createEnvFirstCredentialsProvider,
  type CredentialChain,
  type CredentialSource,
  type WritableCredentialSeam,
} from './credential-chain.ts'


export interface EnvFirstCredentialsOptions {
  keychain?: KeychainStore
  /** 启动时从 Keychain 注入 env 的引用（只影响来源标注，不改变值）。 */
  hydrated?: Readonly<Record<string, CredentialSource>>
  /** 环境来源（默认 process.env；测试传固定对象）。 */
  env?: NodeJS.ProcessEnv
  /** 降级告警出口（默认写 stderr）。 */
  warn?: (message: string) => void
}

export interface EnvFirstCredentialsResult {
  /** 引擎展示 / 探测共用的一条链（来源与请求路径一致）。 */
  chain: CredentialChain
  /** 是否成功替换了运行中 credentials 服务的读面。 */
  applied: boolean
  /** `applied:false` 的原因（人话；不抛错）。 */
  reason?: string
}

function warnToStderr(message: string): void {
  process.stderr.write(`${message}\n`)
}

/**
 * 已替换读面的服务上挂一份**原始读面**（不可枚举；第二次接线复用它，避免把
 * 前一次的 env/keychain 层再套一层——那会让「替换」变成叠加，来源标注开始撒谎）。
 */
const ORIGINAL_SEAM = Symbol.for('personal.agent.credentials.original-seam')

type WiredService = WritableCredentialSeam & { [ORIGINAL_SEAM]?: WritableCredentialSeam }

/** 不依赖真实 seam 的只读空层（组合里没有 credentials 服务时的展示兜底）。 */
const NO_SEAM: WritableCredentialSeam = {
  async resolve() {
    return undefined
  },
  async describe() {
    return { configured: false, writable: false }
  },
}

/**
 * 启动接线：把 credentials 服务的读面换成 env 覆盖优先，返回展示 / 探测共用的链。
 *
 * 必须在**任何请求之前**调用（入口在 boot 之后、建会话之前）。
 */
export function applyEnvFirstCredentials(
  ctx: Context,
  options: EnvFirstCredentialsOptions = {},
): EnvFirstCredentialsResult {
  const warn = options.warn ?? warnToStderr
  const service = (ctx as unknown as { get?: (name: string) => unknown }).get?.('credentials') as
    | WiredService
    | undefined
  if (service === undefined) {
    return {
      chain: createCredentialChain({
        seam: NO_SEAM,
        ...(options.keychain === undefined ? {} : { keychain: options.keychain }),
        ...(options.hydrated === undefined ? {} : { hydrated: options.hydrated }),
        ...(options.env === undefined ? {} : { env: options.env }),
        warn,
      }),
      applied: false,
      reason: '组合里没有 credentials 服务：凭证只能看进程环境（请求路径也不会被替换）',
    }
  }

  /**
   * 捕获**原始**读方法：替换后的服务不能再从自己解析（否则 file 层会无限递归）。
   * 必须 `bind` 住函数本体——`(ref) => service.resolve(ref)` 在调用时仍会取到**被替换后**的方法。
   * 写方法不替换——文件层的 0600 原子写 / 跨进程锁由原服务负责。
   */
  const captured = service[ORIGINAL_SEAM]
  const original: WritableCredentialSeam = captured ?? (() => {
    const resolve = service.resolve.bind(service)
    const describe = service.describe.bind(service)
    const seam: WritableCredentialSeam = {
      resolve: (ref) => resolve(ref),
      describe: (ref) => describe(ref),
      ...(service.set === undefined ? {} : { set: (ref: string, value: string) => service.set!(ref, value) }),
      ...(service.unset === undefined ? {} : { unset: (ref: string) => service.unset!(ref) }),
      ...(service.readRecord === undefined ? {} : { readRecord: (key: string) => service.readRecord!(key) }),
      ...(service.describeRecord === undefined ? {} : { describeRecord: (key: string) => service.describeRecord!(key) }),
      ...(service.listRecords === undefined ? {} : { listRecords: () => service.listRecords!() }),
      ...(service.modifyRecord === undefined
        ? {}
        : { modifyRecord: (key: string, mutate: (current: unknown) => Promise<unknown>) => service.modifyRecord!(key, mutate) }),
      ...(service.deleteRecord === undefined ? {} : { deleteRecord: (key: string) => service.deleteRecord!(key) }),
    }
    try {
      Object.defineProperty(service, ORIGINAL_SEAM, { value: seam, enumerable: false, configurable: true })
    } catch {
      // 不可扩展对象：仍返回可用 seam，只是下次接线会重新捕获（本进程只接一次）。
    }
    return seam
  })()

  const provider = createEnvFirstCredentialsProvider({
    seam: original,
    ...(options.keychain === undefined ? {} : { keychain: options.keychain }),
    ...(options.hydrated === undefined ? {} : { hydrated: options.hydrated }),
    ...(options.env === undefined ? {} : { env: options.env }),
    warn,
  })

  /**
   * 只替换读面。`describe` 的 `writable` 仍来自原服务（页面据此决定能否写文件）。
   * 用 `Object.assign` 写实例自有属性：原型上的文件实现保持不动，
   * 卸载 / 重建组合时不需要还原（service 随 fiber 一起销毁）。
   */
  try {
    Object.assign(service as unknown as Record<string, unknown>, {
      resolve: provider.resolve,
      describe: provider.describe,
    })
  } catch (error) {
    return {
      chain: createCredentialChain({
        seam: original,
        ...(options.keychain === undefined ? {} : { keychain: options.keychain }),
        ...(options.hydrated === undefined ? {} : { hydrated: options.hydrated }),
        ...(options.env === undefined ? {} : { env: options.env }),
        warn,
      }),
      applied: false,
      reason: `credentials 服务读面替换失败（请求路径仍是文件优先）：${error instanceof Error ? error.message : String(error)}`,
    }
  }

  return {
    chain: createCredentialChain({
      seam: original,
      ...(options.keychain === undefined ? {} : { keychain: options.keychain }),
      ...(options.hydrated === undefined ? {} : { hydrated: options.hydrated }),
      ...(options.env === undefined ? {} : { env: options.env }),
      warn,
    }),
    applied: true,
  }
}
