import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { createDefaultAgentPolicy } from '@personal/agent-policy'
import { boot, reconcileProfilePatches } from '@deepseek-ai/dsh-app-boot'
import { auditComposition, type StartupAuditOptions } from './audit.ts'
import { inspectComposition, type CompositionLayer, type EntryView } from './composition.ts'
import {
  CONFIG_SCHEMA_VERSION,
  loadOverlayLayers,
  loadProfileComposition,
  patchHashOf,
  type CompositionMetadata,
  type ProfileRuntimeOptions,
  type ResolvedProfile,
} from './profile-runtime.ts'

export type { CompositionLayer, EntryView } from './composition.ts'
export type { CompositionMetadata } from './profile-runtime.ts'
export { StartupAuditError } from './audit.ts'

export interface LaunchOptions {
  /** 诊断前缀。 */
  binName: string
  layers: readonly CompositionLayer[]
  /** 启动审计的必需服务清单。 */
  requiredServices: readonly string[]
  /**
   * 裸包名的解析基准（一个 package.json 的 file URL）。
   * 不传则只有相对路径 / file URL / cordis: 内置可解析。
   */
  bareModuleBaseUrl?: string
  profile?: Omit<ProfileRuntimeOptions, 'binName'>
  overlays?: readonly string[]
  warn?: (line: string) => void
}

export interface LaunchedComposition {
  ctx: Context
  /** 组合清单 + 运行时状态的合成视图（启动审计之后取）。 */
  entries: EntryView[]
  /** 重放 patch 时被跳过的告警（例如 patch 指向不存在的 id）。 */
  warnings: string[]
  /** 本次生成的根配置：空清单，组合全部来自 patch 层。 */
  rootConfigPath: string
  layers: readonly CompositionLayer[]
  composition: CompositionMetadata
  profileHome?: string
  moduleHmr: boolean
  reloadProfileConfig?: () => Promise<string[]>
  /** 卸载整棵树并删除临时根配置。 */
  dispose(): Promise<void>
}

/**
 * 根配置是 Loader 锚定 `baseUrl` 所必需的真实文件；内容固定为空清单，
 * 这样组合的唯一真源就是 layers（不会出现「文件里也有一份」的第二事实源）。
 */
const ROOT_CONFIG = '# 空清单：组合全部来自 patch 层；不要在这里手写行。\n[]\n'

/** 运行时是否提供某服务（避免为 dsh-hmr 加类型依赖：模块层只按名字探测）。 */
function ctxHasService(ctx: Context, name: string): boolean {
  const get = (ctx as unknown as { get?: (name: string) => unknown }).get
  return typeof get === 'function' && get.call(ctx, name) !== undefined
}

/**
 * 从运行时读实际策略标识（策略 Bundle 未装 / 无运行时上下文时用内置默认标识）。
 *
 * 安装事务（`plugin-manager`）拍快照时也用它：`policyId` 是九项组合事实之一，
 * 必须与 Run 启动固化的是同一口径（实际生效的策略实现，不是声明）。
 */
export function policyIdOf(ctx: Context | undefined): string {
  const get = ctx === undefined ? undefined : (ctx as unknown as { get?: (name: string) => unknown }).get
  const value = typeof get === 'function' ? (get.call(ctx as Context, 'agentPolicy') as { policyId?: unknown } | undefined) : undefined
  return typeof value?.policyId === 'string' && value.policyId.length > 0
    ? value.policyId
    : createDefaultAgentPolicy().policyId
}

/**
 * Profile 启动的 host 准备：在 Loader 安装后、任何组合行挂载前提供 `profileContext`
 * 与 `appReady`。这是 dsh-hmr 的公开前置（它读 `ctx.get('profileContext')` 与
 * `ctx.get('appReady')`）；无 `--profile` 时不注册这两项，行为零变化。
 */
function profilePrepare(resolved: ResolvedProfile): (ctx: Context) => void {
  return (ctx: Context) => {
    const context = {
      name: resolved.name,
      dir: resolved.dir,
      patchPath: resolved.patchPath,
      installAnchor: resolved.installAnchor,
      cwd: process.cwd(),
      home: resolved.home,
      // 启动时选中的 bundle 列表（不含被跳过的；跳过项另有告警）。
      startedBundles: resolved.bundles.map((bundle) => bundle.name),
      overlays: resolved.overlayPatches.map((patch) => structuredClone(patch)),
      telemetryDisabledEnv: process.env.DSH_TELEMETRY_DISABLED,
    }
    const provide = (ctx as unknown as { provide: (name: string, value: unknown) => unknown }).provide
    provide.call(ctx, 'profileContext', context)
    // dsh-hmr 要求应用就绪信号；本入口没有异步 surface 初始化，启动审计后即视为就绪。
    provide.call(ctx, 'appReady', {
      onReady: (callback: () => void): (() => void) => {
        callback()
        return () => {}
      },
      ready: true,
    })
  }
}

export async function launchComposition(options: LaunchOptions): Promise<LaunchedComposition> {
  const profileOptions = options.profile === undefined ? undefined : {
    ...options.profile,
    installAnchor: options.profile.installAnchor ?? (options.bareModuleBaseUrl?.startsWith('file:')
      ? fileURLToPath(options.bareModuleBaseUrl) : undefined),
  }
  const resolved = profileOptions === undefined
    ? undefined
    : loadProfileComposition({
        ...profileOptions,
        baseLayers: options.layers,
        overlays: options.overlays ?? [],
        binName: options.binName,
        ...(options.warn === undefined ? {} : { warn: options.warn }),
      })
  const overlayLayers = loadOverlayLayers(options.binName, options.overlays ?? [])
  // 有 Profile 时内置代码层已写成 `@personal/engine-bundle`（bundle 0），不再重复 prepend。
  const layers: CompositionLayer[] = [
    ...(resolved === undefined ? options.layers : []),
    ...(resolved === undefined ? [] : resolved.layers),
    ...overlayLayers,
  ]

  const dir = mkdtempSync(join(tmpdir(), `${options.binName}-`))
  const rootConfigPath = join(dir, 'cordis.yml')
  writeFileSync(rootConfigPath, ROOT_CONFIG)

  const cleanup = (): void => {
    rmSync(dir, { recursive: true, force: true })
  }

  // 引擎按引用接收 insert 行（Include 的 patch 算法不会克隆它们），后续层的覆盖会写回这些行对象。
  // 先克隆一次，保证调用方的组合清单在启动后仍是「原始层」——V1/V4 的来源追踪依赖这一点。
  const patches = structuredClone(layers.flatMap((layer) => layer.patches))
  let ctx: Context
  try {
    ctx = await boot(
      options.binName,
      rootConfigPath,
      patches,
      resolved === undefined ? undefined : profilePrepare(resolved),
      options.bareModuleBaseUrl,
    )
  } catch (error) {
    cleanup()
    throw error
  }

  const audit: StartupAuditOptions = {
    binName: options.binName,
    requiredServices: options.requiredServices,
    ...(options.warn === undefined ? {} : { warn: options.warn }),
  }
  try {
    await auditComposition(ctx, audit)
  } catch (error) {
    try {
      await ctx.fiber.dispose()
    } finally {
      cleanup()
    }
    throw error
  }

  const view = inspectComposition(ctx, layers)
  const composition: CompositionMetadata = {
    profile: resolved?.name ?? options.binName,
    profileDir: resolved?.dir ?? null,
    bundles: resolved?.bundles.map((bundle) => ({ ...bundle })) ?? [],
    lockHash: resolved?.lockHash ?? '',
    patchHash: patchHashOf(layers),
    requiredServices: [...options.requiredServices],
    configSchemaVersion: resolved?.configSchemaVersion ?? CONFIG_SCHEMA_VERSION,
    policyId: policyIdOf(ctx),
  }

  /**
   * 组合事实前移：配置层重载（本入口或 dev 的 dsh-hmr）成功后，重读 Profile 并更新
   * `composition`。新 Run 固化新快照；活跃 Run 的 `runs.composition_snapshot_id` 不变。
   * `policyId` 不随重载变（运行时策略实现固定于构造时；换策略需新运行时）。
   */
  const applyFreshComposition = (fresh: ResolvedProfile, freshLayers: readonly CompositionLayer[]): void => {
    // 组合投影与层列表也前移：备份 / 诊断读的是同一个 launched 对象，不能只改哈希不改行。
    layers.splice(0, layers.length, ...freshLayers)
    const nextView = inspectComposition(ctx, freshLayers)
    view.entries.splice(0, view.entries.length, ...nextView.entries)
    view.warnings.splice(0, view.warnings.length, ...nextView.warnings)
    Object.assign(composition, {
      profile: fresh.name,
      profileDir: fresh.dir,
      bundles: fresh.bundles.map((bundle) => ({ ...bundle })),
      lockHash: fresh.lockHash,
      patchHash: patchHashOf(freshLayers),
      requiredServices: [...options.requiredServices],
      configSchemaVersion: fresh.configSchemaVersion,
    } satisfies Omit<CompositionMetadata, 'policyId'>)
  }

  // dev Profile 的 dsh-hmr 自己会重组合并 emit `app-boot/config-reload`；入口只吃事件更新元数据，
  // 不再重复 reconcile（否则同一次保存会跑两遍）。
  if (profileOptions !== undefined) {
    ctx.on('app-boot/config-reload', () => {
      try {
        const fresh = loadProfileComposition({
          ...profileOptions,
          baseLayers: options.layers,
          overlays: options.overlays ?? [],
          binName: options.binName,
          ...(options.warn === undefined ? {} : { warn: options.warn }),
        })
        applyFreshComposition(fresh, [...fresh.layers, ...loadOverlayLayers(options.binName, options.overlays ?? [])])
      } catch {
        // 事件监听只更新诊断 / 快照元数据；读失败不改变已生效的组合。
      }
    })
  }

  /**
   * 配置层热重载：重读 Profile（bundle 列表 / profile patch / home patch）+ 命令行 overlay，
   * 用 dsh 的 `reconcileProfilePatches` 替换根 Include 的完整 patch 列表。
   * 不触碰模块缓存（模块层替换只有 dev Profile 的 dsh-hmr 有）。
   */
  const reloadProfileConfig = profileOptions === undefined || resolved === undefined
    ? undefined
    : async (): Promise<string[]> => {
        const fresh = loadProfileComposition({
          ...profileOptions,
          baseLayers: options.layers,
          overlays: options.overlays ?? [],
          binName: options.binName,
          ...(options.warn === undefined ? {} : { warn: options.warn }),
        })
        const freshLayers: CompositionLayer[] = [
          ...fresh.layers,
          ...loadOverlayLayers(options.binName, options.overlays ?? []),
        ]
        const freshPatches = structuredClone(freshLayers.flatMap((layer) => layer.patches))
        const warnings = await reconcileProfilePatches(ctx, freshPatches, options.binName)
        applyFreshComposition(fresh, freshLayers)
        return warnings
      }

  return {
    ctx,
    entries: view.entries,
    warnings: view.warnings,
    rootConfigPath,
    layers,
    composition,
    moduleHmr: ctxHasService(ctx, 'hmr'),
    ...(resolved === undefined ? {} : { profileHome: resolved.home }),
    ...(reloadProfileConfig === undefined ? {} : { reloadProfileConfig }),
    async dispose() {
      try {
        await ctx.fiber.dispose()
      } finally {
        cleanup()
      }
    },
  }
}
