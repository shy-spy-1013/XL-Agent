import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, watch, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  loadOptionalPatches,
  loadOverlayPatches,
  loadProfile,
  readProfileManifest,
  reportSkippedBundles,
  resolveProfileDir,
  type Profile,
} from '@deepseek-ai/dsh-app-boot'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import type { CompositionLayer } from './composition.ts'


/** 仓库内置 Profile 模板目录（`<repo>/profiles`）；复制到 `$DSH_HOME/profiles` 后由 dsh 加载。 */
export const ENGINE_PROFILES_ROOT = fileURLToPath(new URL('../../../../profiles/', import.meta.url))

/** 内置三模板；dsh 的 PROFILE_TEMPLATES 没有 dev，本工程自建。 */
export const ENGINE_PROFILE_NAMES = ['web', 'headless', 'dev'] as const
export type EngineProfileName = (typeof ENGINE_PROFILE_NAMES)[number]

export const CONFIG_SCHEMA_VERSION = 'config-schema@1'

/** 组合事实（inspect 与快照共用同一形状，不写第二套）。 */
export interface CompositionMetadata {
  /** Profile 名；无 `--profile` 时是入口标识（chat / web）。 */
  profile: string
  /** Profile 目录（无 `--profile` 时为 null）。 */
  profileDir: string | null
  /** bundle 有序列表（含解析到的精确版本）。 */
  bundles: Array<{ name: string; version: string }>
  /** 锁文件哈希（无 Profile / 无锁文件时为空串）。 */
  lockHash: string
  /** Patch 列表的 sha256（按应用顺序序列化）。 */
  patchHash: string
  /** 启动审计的必需服务清单。 */
  requiredServices: string[]
  configSchemaVersion: string
  /** 实际使用的策略实现标识（由运行时 / 组合提供）。 */
  policyId: string
}

export interface ProfileRuntimeOptions {
  name: string
  /** `$DSH_HOME`；测试传临时目录，绝不读写真实家目录。 */
  home?: string
  /** 安装锚点（当前包的 package.json）；缺省由入口传入 `CHAT_BASE_URL` 的等价文件 URL。 */
  installAnchor?: string
  /** 诊断前缀。 */
  binName?: string
  /**
   * 内置代码层（`chatLayers` / `webLayers`）。它会生成 `@personal/engine-bundle` 的
   * patch 文件并作为 bundle 列表第一项——这样 dsh-hmr 的 `readProfilePatches` 也能
   * 读到完整组合（否则它的重组合会把内置行全部丢掉）。
   */
  baseLayers?: readonly CompositionLayer[]
  /** 命令行 `--patch` 文件路径：启动时最后叠加，同时交给 dsh-hmr 的 profileContext.overlays。 */
  overlays?: readonly string[]
  /** 收集跳过 Bundle 的告警（缺省写 stderr）。 */
  warn?: (line: string) => void
}

export interface ResolvedProfile {
  name: string
  dir: string
  patchPath: string
  home: string
  installAnchor: string
  /** 仅 Bundle + Profile + Home patch 三层（不含内置代码层与命令行 overlay）。 */
  layers: CompositionLayer[]
  bundles: Array<{ name: string; version: string }>
  lockHash: string
  patchHash: string
  configSchemaVersion: string
  skippedBundles: Profile['skippedBundles']
  /** 命令行 overlay 的解析结果（仅给 dsh-hmr 的 profileContext；启动时另由 launch 叠加）。 */
  overlayPatches: PatchOptions[]
}

export const DEFAULT_INSTALL_ANCHOR = fileURLToPath(new URL('../package.json', import.meta.url))

/**
 * 内置代码层的 Bundle 包名：模板把它列为第一个 bundle，启动时把 `baseLayers`
 * 的 patch 原样写成它的 `cordis.patch.yml`（JSON 是合法 YAML）。
 *
 * 为什么不是「launch 直接 prepend 基础层」：dsh-hmr 的配置重载通过
 * `readProfilePatches` 只读 bundle + profile + home patch；基础层不在 bundle 里
 * 就会被它的首次重组合丢掉。把它变成 bundle 0，四层叠加顺序不变，HMR 也能读全。
 */
export const ENGINE_BUNDLE_NAME = '@personal/engine-bundle'
const ENGINE_BUNDLE_VERSION = '0.1.0'

function writeEngineBundle(dir: string, baseLayers: readonly CompositionLayer[]): void {
  const bundleDir = join(dir, 'node_modules', '@personal', 'engine-bundle')
  mkdirSync(bundleDir, { recursive: true })
  writeFileSync(join(bundleDir, 'package.json'), `${JSON.stringify({
    name: ENGINE_BUNDLE_NAME,
    version: ENGINE_BUNDLE_VERSION,
    private: true,
    type: 'module',
    engines: { dsh: '0.2.1-rc.3' },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }, null, 2)}\n`)
  // JSON 是合法 YAML：不引入第二套序列化依赖，且 patch 结构（含 !!js 表达式的字符串）原样保留。
  writeFileSync(join(bundleDir, 'cordis.patch.yml'), `${JSON.stringify(baseLayers.flatMap((layer) => layer.patches), null, 2)}\n`)
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 入口 argv 里的 Profile 选项：`--profile <name>` / `--profile=<name>`；`--patch <file>` 可重复。 */
export interface ProfileArgs {
  profile?: string
  overlays: string[]
}

export function parseProfileArgs(argv: readonly string[]): ProfileArgs {
  let profile: string | undefined
  const overlays: string[] = []
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? ''
    if (arg === '--profile' || arg.startsWith('--profile=')) {
      const value = arg.startsWith('--profile=') ? arg.slice('--profile='.length) : argv[index + 1]
      if (value === undefined || value.length === 0) throw new Error('--profile 需要一个 Profile 名（web / headless / dev）')
      profile = value
      if (!arg.startsWith('--profile=')) index += 1
      continue
    }
    if (arg === '--patch' || arg.startsWith('--patch=')) {
      const value = arg.startsWith('--patch=') ? arg.slice('--patch='.length) : argv[index + 1]
      if (value === undefined || value.length === 0) throw new Error('--patch 需要一个 patch 文件路径')
      overlays.push(value)
      if (!arg.startsWith('--patch=')) index += 1
    }
  }
  return { ...(profile === undefined ? {} : { profile }), overlays }
}

/** 合法 Profile 名：拒绝路径分隔符与 `.` / `..`（与 dsh resolveProfileDir 同口径，先给出本工程错误）。 */

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/**
 * 合法 Profile 名（与 dsh resolveProfileDir 同口径）：拒绝空名 / 路径分隔符 / `.` / `..` / `node_modules`。
 * 名字不必是三个内置模板之一——已存在的自定义 Profile 目录同样可加载；只有「不存在且无模板」才报错。
 */
export function assertProfileName(name: string): string {
  if (name === '' || name.includes('/') || name.includes('\\') || name === '.' || name === '..' || name === 'node_modules') {
    throw new Error(`无效 Profile 名 ${JSON.stringify(name)}；可用内置模板：${ENGINE_PROFILE_NAMES.join(' / ')}`)
  }
  return name
}

/**
 * 把仓库模板复制到 `$DSH_HOME/profiles/<name>`（只在目标不存在时；不覆盖用户已改的 Profile）。
 *
 * 复制的三个文件：`package.json`（bundle 列表 + engines.dsh）、`cordis.patch.yml`、
 * `pnpm-lock.yaml`。dev 模板里的 `__PROFILE_DIR__` 占位符替换成目标绝对路径——
 * dsh-hmr 的模块层监听需要绝对 base，模板本身不能硬编码某一台机器的家目录。
 */
export function installEngineProfile(name: string, home: string): string {
  const profileName = assertProfileName(name)
  const dir = resolveProfileDir(profileName, home)
  if (existsSync(join(dir, 'package.json'))) return dir
  const template = join(ENGINE_PROFILES_ROOT, profileName)
  if (!existsSync(join(template, 'package.json'))) {
    throw new Error(
      `Profile ${JSON.stringify(name)} 不存在（${dir}），也没有同名内置模板；可用模板：${ENGINE_PROFILE_NAMES.join(' / ')}`,
    )
  }
  mkdirSync(dir, { recursive: true })
  cpSync(template, dir, { recursive: true })
  const patchPath = join(dir, 'cordis.patch.yml')
  if (existsSync(patchPath)) {
    const text = readFileSync(patchPath, 'utf8').replaceAll('__PROFILE_DIR__', dir.replaceAll("'", "''"))
    writeFileSync(patchPath, text)
  }
  return dir
}

function readBundleVersion(binName: string, packageDir: string): string {
  const manifest = readProfileManifest(binName, packageDir) as { version?: unknown }
  if (typeof manifest.version !== 'string' || manifest.version.length === 0) {
    throw new Error(`${binName}: Profile bundle ${packageDir} 的 package.json 缺少精确 version`)
  }
  return manifest.version
}

/** 锁文件哈希：优先 pnpm / npm / yarn 锁文件，退而哈希 package.json（profile 无锁文件时）。 */
function lockHashOf(dir: string): string {
  for (const filename of ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock']) {
    const candidate = join(dir, filename)
    if (existsSync(candidate)) return sha256File(candidate)
  }
  return sha256File(join(dir, 'package.json'))
}

/** Patch 哈希：按应用顺序序列化，同输入同哈希（`structuredClone` 后序列化，排除函数）。 */
export function patchHashOf(layers: readonly CompositionLayer[]): string {
  return sha256(JSON.stringify(structuredClone(layers.map((layer) => layer.patches))))
}

/** 解析命令行 `--patch <file>` 覆盖层（最后叠加；缺失文件 fail loud）。 */
export function loadOverlayLayers(binName: string, overlays: readonly string[]): CompositionLayer[] {
  return overlays.map((file) => ({
    label: `overlay:${basename(file)}`,
    patches: loadOverlayPatches(binName, file),
  }))
}

/**
 * 加载 Profile：复制模板（首次）→ dsh `loadProfile`（bundle 层）→ Profile patch 层 →
 * `$DSH_HOME/cordis.patch.yml` 层。
 *
 * 不启动、不写库；`--inspect` 与真实启动共用这一条路径。
 */
export function loadProfileComposition(options: ProfileRuntimeOptions): ResolvedProfile {
  const name = assertProfileName(options.name)
  const home = options.home ?? resolveDshHome()
  const installAnchor = options.installAnchor ?? DEFAULT_INSTALL_ANCHOR
  const binName = options.binName ?? 'profile'
  installEngineProfile(name, home)
  if (options.baseLayers !== undefined) writeEngineBundle(join(home, 'profiles', name), options.baseLayers)
  const profile = loadProfile(binName, name, installAnchor, home)
  if (options.warn !== undefined) {
    for (const skipped of profile.skippedBundles) {
      options.warn(`${binName}: skipping profile bundle ${JSON.stringify(skipped.packageName)}: ${skipped.reason}`)
    }
  } else {
    reportSkippedBundles(binName, profile)
  }

  const bundleLayers: CompositionLayer[] = profile.layers.map((layer) => ({
    label: `bundle:${layer.packageName}`,
    patches: layer.patches,
  }))
  const profileLayer: CompositionLayer = { label: `profile:${name}`, patches: profile.patches }
  const homePatch = join(home, 'cordis.patch.yml')
  const homePatches = loadOptionalPatches(binName, homePatch) ?? []
  const homeLayers: CompositionLayer[] = homePatches.length === 0 ? [] : [{ label: 'home-patch', patches: homePatches }]

  const layers = [...bundleLayers, profileLayer, ...homeLayers]
  return {
    name,
    dir: profile.dir,
    patchPath: profile.patchPath,
    home,
    installAnchor,
    layers,
    bundles: profile.layers.map((layer) => ({
      name: layer.packageName,
      version: readBundleVersion(binName, layer.packageDir),
    })),
    lockHash: lockHashOf(profile.dir),
    patchHash: patchHashOf(layers),
    configSchemaVersion: CONFIG_SCHEMA_VERSION,
    skippedBundles: profile.skippedBundles,
    overlayPatches: options.overlays === undefined ? [] : loadOverlayLayers(binName, options.overlays).flatMap((layer) => layer.patches),
  }
}

/**
 * 生产 Profile 的配置层热重载监听：只监听会改变组合的**文件**（Profile patch /
 * package.json / 锁文件 + `$DSH_HOME/cordis.patch.yml`），变化后串行调用 `onChange`。
 *
 * 只做配置层（模块层热替换只有 dev Profile 的 dsh-hmr）。`onChange` 抛错走 `onError`，
 * 不让一次坏编辑杀掉进程（失败会留在 stderr，下一次保存再试）。
 */
export function watchProfileFiles(input: {
  dir: string
  home: string
  onChange: () => void | Promise<void>
  onError?: (error: unknown) => void
  debounceMs?: number
}): () => void {
  const watched = new Set(['cordis.patch.yml', 'package.json', 'pnpm-lock.yaml'])
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  let dirty = false
  const fire = async (): Promise<void> => {
    if (running) {
      dirty = true
      return
    }
    running = true
    try {
      await input.onChange()
    } catch (error) {
      input.onError?.(error)
    } finally {
      running = false
      if (dirty) {
        dirty = false
        void fire()
      }
    }
  }
  const schedule = (filename: string | null): void => {
    if (filename !== null && !watched.has(basename(String(filename)))) return
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      void fire()
    }, input.debounceMs ?? 100)
  }
  const closers: Array<() => void> = []
  for (const directory of new Set([input.dir, input.home])) {
    if (!existsSync(directory)) continue
    const watcher = watch(directory, (_event, filename) => schedule(filename === null ? null : String(filename)))
    closers.push(() => watcher.close())
  }
  return () => {
    if (timer !== undefined) clearTimeout(timer)
    for (const close of closers) close()
  }
}
