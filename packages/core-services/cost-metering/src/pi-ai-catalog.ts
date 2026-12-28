import { deepseekOfficialPrice } from './official-cny.ts'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import type { PriceEntry, PriceTable } from '@personal/guardrails'
import type { ModelPriceInfo } from './contract.ts'

/**
 * 从 `@earendil-works/pi-ai` 安装目录的 `dist/providers/data/*.json` 读取官方内置单价。
 *
 * 设计纪律：
 * 1. 随依赖升级自动跟进，不维护写死副本；
 * 2. 只按精确 `provider/model` 匹配官方目录，绝不跨自建 Provider 按模型名猜价；
 * 3. 解析失败或目录缺文件时静默降级为空目录（未定价），绝不阻断启动或编造单价。
 */

export interface OfficialModelCatalogEntry {
  readonly providerId: string
  readonly modelId: string
  readonly name: string
  readonly inputPerMtokUsd: number
  readonly outputPerMtokUsd: number
  readonly cachedPerMtokUsd: number
  readonly cacheWritePerMtokUsd: number
  readonly contextWindow: number | null
  readonly toolCalling?: boolean
}

export type OfficialPriceCatalog = ReadonlyMap<string, OfficialModelCatalogEntry>

let cachedCatalog: OfficialPriceCatalog | null = null

let resolved = false
export function getPiAiCatalogDiagnostics() {
  const entryCount = loadPiAiPriceCatalog().size
  return { loaded: entryCount > 0, entryCount, resolved }
}

export function modelPriceKey(providerId: string, modelId: string): string {
  return `${providerId.trim().toLowerCase()}/${modelId.trim()}`
}

function tryResolvePiAiDataDir(fromUrls: readonly string[]): string | null {
  for (const base of fromUrls) {
    try {
      const req = createRequire(base)
      // 方式 1：从 dsh-llm-pi-ai 主入口定位同级 node_modules/@earendil-works/pi-ai/dist/providers/data
      // （@earendil-works/pi-ai 的 exports 未开放 ./package.json 或主入口，pnpm 虚拟存储下两者恒同级）
      try {
        const dshMain = req.resolve('@deepseek-ai/dsh-llm-pi-ai')
        let cursor = dirname(dshMain)
        for (let depth = 0; depth < 6; depth += 1) {
          const candidate = join(cursor, '@earendil-works', 'pi-ai', 'dist', 'providers', 'data')
          if (existsSync(candidate)) return candidate
          const nested = join(cursor, 'node_modules', '@earendil-works', 'pi-ai', 'dist', 'providers', 'data')
          if (existsSync(nested)) return nested
          const parent = resolve(cursor, '..')
          if (parent === cursor) break
          cursor = parent
        }
      } catch {
        // 继续尝试下一个方式
      }
      try {
        const main = req.resolve('@earendil-works/pi-ai')
        const dir = join(dirname(main), 'providers', 'data')
        if (existsSync(dir)) return dir
      } catch { /* 尝试包信息 */ }
      // 方式 2：若未来 pi-ai 开放 package.json 导出则直接解析
      try {
        const pkg = req.resolve('@earendil-works/pi-ai/package.json')
        const dataDir = join(dirname(pkg), 'dist', 'providers', 'data')
        if (existsSync(dataDir)) return dataDir
      } catch {
        // 继续尝试下一个基路径
      }
    } catch {
      // 忽略无效基路径
    }
  }
  return null
}

function finiteNonNeg(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function parseProviderFile(filePath: string, target: Map<string, OfficialModelCatalogEntry>): void {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return
  for (const apiGroup of Object.values(raw as Record<string, unknown>)) {
    if (typeof apiGroup !== 'object' || apiGroup === null || Array.isArray(apiGroup)) continue
    for (const entry of Object.values(apiGroup as Record<string, unknown>)) {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
      const record = entry as Record<string, unknown>
      const id = typeof record.id === 'string' ? record.id.trim() : ''
      const provider = typeof record.provider === 'string' ? record.provider.trim().toLowerCase() : ''
      if (id.length === 0 || provider.length === 0) continue
      const cost = record.cost
      if (typeof cost !== 'object' || cost === null || Array.isArray(cost)) continue
      const costRec = cost as Record<string, unknown>
      const input = finiteNonNeg(costRec.input)
      const output = finiteNonNeg(costRec.output)
      if (input === null || output === null) continue
      // 0/0 的占位目录条目不冒充已定价（例如部分免费/套餐聚合目录）
      if (input === 0 && output === 0) continue
      const cacheRead = finiteNonNeg(costRec.cacheRead) ?? input
      const cacheWrite = finiteNonNeg(costRec.cacheWrite) ?? 0
      const contextWindow =
        typeof record.contextWindow === 'number' && Number.isInteger(record.contextWindow) && record.contextWindow > 0
          ? record.contextWindow
          : null
      const name = typeof record.name === 'string' && record.name.trim().length > 0 ? record.name.trim() : id
      const key = modelPriceKey(provider, id)
      if (!target.has(key)) {
        target.set(key, {
          providerId: provider,
          modelId: id,
          name,
          inputPerMtokUsd: input,
          outputPerMtokUsd: output,
          cachedPerMtokUsd: cacheRead,
          cacheWritePerMtokUsd: cacheWrite,
          contextWindow,
          ...(typeof record.toolCalling === 'boolean' ? { toolCalling: record.toolCalling } : {}),
        })
      }
    }
  }
}

/** 读取并缓存 pi-ai 安装目录里的官方模型单价目录。 */
export function loadPiAiPriceCatalog(options: { dataDir?: string; forceReload?: boolean } = {}): OfficialPriceCatalog {
  if (options.dataDir === undefined && !options.forceReload && cachedCatalog !== null) {
    return cachedCatalog
  }
  const dataDir = options.dataDir ?? tryResolvePiAiDataDir([import.meta.url])
  const catalog = new Map<string, OfficialModelCatalogEntry>()
  if (dataDir !== null && existsSync(dataDir)) {
    let files: string[] = []
    try {
      files = readdirSync(dataDir)
    } catch {
      files = []
    }
    for (const file of files) {
      if (!file.endsWith('.json') || file.startsWith('.')) continue
      parseProviderFile(join(dataDir, file), catalog)
    }
  }
  if (options.dataDir === undefined) {
    resolved = dataDir !== null && existsSync(dataDir)
    cachedCatalog = catalog
  }
  return catalog
}

/** 扩展价目条目（向后兼容 guardrails PriceEntry，支持可选 billing_mode 与 CNY 自填单价）。 */
export type ExtendedPriceEntry = PriceEntry & {
  readonly billing_mode?: 'per_token' | 'plan'
  readonly currency?: 'USD' | 'CNY'
  readonly input_per_mtok_cny?: number
  readonly output_per_mtok_cny?: number
  readonly cached_per_mtok_cny?: number
}

export type ExtendedPriceTable = Readonly<Record<string, ExtendedPriceEntry>>

/**
 * 解析单个模型的有效单价：
 * 1. 用户配置 `customPrices` 最优先（支持 `billing_mode: 'plan'` 包月套餐或自定义 USD/CNY 单价）；
 * 2. DeepSeek 直连优先使用人民币分时价，其他渠道优先匹配本渠道美元目录。
 * 3. 目录未收录的 DeepSeek 渠道使用人民币参考价，其余保持未定价。
 */
export function resolveModelPricing(
  providerId: string,
  modelId: string,
  customPrices: ExtendedPriceTable = {},
  officialCatalog: OfficialPriceCatalog = loadPiAiPriceCatalog(),
): ModelPriceInfo {
  const exactKey = `${providerId}/${modelId}`
  const normKey = modelPriceKey(providerId, modelId)
  const custom = customPrices[exactKey] ?? customPrices[normKey]
  if (custom !== undefined) {
    if (custom.billing_mode === 'plan') {
      return {
        providerId,
        modelId,
        source: 'plan', pricingBasis: 'plan',
        inputPerMtokUsd: 0,
        outputPerMtokUsd: 0,
        cachedPerMtokUsd: 0,
      }
    }
    if (custom.currency === 'CNY') {
      const inCny = custom.input_per_mtok_cny ?? custom.input_per_mtok_usd
      const outCny = custom.output_per_mtok_cny ?? custom.output_per_mtok_usd
      const cachedCny = custom.cached_per_mtok_cny ?? custom.cached_per_mtok_usd
      return {
        providerId,
        modelId,
        source: 'custom', pricingBasis: 'custom_override',
        currency: 'CNY',
        inputPerMtokUsd: custom.input_per_mtok_usd,
        outputPerMtokUsd: custom.output_per_mtok_usd,
        cachedPerMtokUsd: custom.cached_per_mtok_usd,
        inputPerMtokCny: inCny,
        outputPerMtokCny: outCny,
        cachedPerMtokCny: cachedCny,
      }
    }
    return {
      providerId,
      modelId,
      source: 'custom', pricingBasis: 'custom_override',
      currency: 'USD',
      inputPerMtokUsd: custom.input_per_mtok_usd,
      outputPerMtokUsd: custom.output_per_mtok_usd,
      cachedPerMtokUsd: custom.cached_per_mtok_usd,
    }
  }
  // 官方直连按人民币分时计价，第三方先查本渠道的美元目录。
  const deepseek = deepseekOfficialPrice(providerId, modelId)
  if (providerId.trim().toLowerCase() === 'deepseek' && deepseek) return deepseek
  const official = officialCatalog.get(normKey)
  if (official !== undefined) {
    return {
      providerId,
      modelId,
      source: 'official', pricingBasis: 'official_api',
      currency: 'USD',
      inputPerMtokUsd: official.inputPerMtokUsd,
      outputPerMtokUsd: official.outputPerMtokUsd,
      cachedPerMtokUsd: official.cachedPerMtokUsd,
      cacheWritePerMtokUsd: official.cacheWritePerMtokUsd,
    }
  }
  if (deepseek) return deepseek
  return {
    providerId,
    modelId,
    source: 'unpriced', pricingBasis: 'unpriced',
    inputPerMtokUsd: 0,
    outputPerMtokUsd: 0,
    cachedPerMtokUsd: 0,
  }
}

/**
 * 合并官方单价目录与用户自定义单价，供 `@personal/guardrails` 的 `estimateCost` 消费。
 * 标成「包月套餐（plan）」的模型排除在可计价表之外，避免算成 $0 伪精确。
 * `currency === 'CNY'` 的自定义单价按当前汇率折算回美元给 USD 护栏熔断器消费。
 */
export function buildEffectivePriceTable(
  customPrices: ExtendedPriceTable = {},
  officialCatalog: OfficialPriceCatalog = loadPiAiPriceCatalog(),
  usdToCnyRate: number = 7.2,
  models: readonly { providerId: string; modelId: string }[] = [],
): PriceTable {
  const safeRate = typeof usdToCnyRate === 'number' && Number.isFinite(usdToCnyRate) && usdToCnyRate > 0 ? usdToCnyRate : 7.2
  const merged: PriceTable = {}
  for (const [key, entry] of officialCatalog.entries()) {
    merged[key] = {
      input_per_mtok_usd: entry.inputPerMtokUsd,
      output_per_mtok_usd: entry.outputPerMtokUsd,
      cached_per_mtok_usd: entry.cachedPerMtokUsd,
    }
  }
  // 与账单同一优先级，预占取高峰价。显式请求也覆盖未收录的渠道别名。
  const defaults = ['deepseek-flash', 'deepseek-v4-pro'].map(modelId => ({ providerId: 'deepseek', modelId }))
  for (const { providerId, modelId } of [...defaults, ...officialCatalog.values(), ...models]) {
    const key = modelPriceKey(providerId, modelId)
    if (providerId.trim().toLowerCase() !== 'deepseek' && officialCatalog.has(key)) continue
    const price = deepseekOfficialPrice(providerId, modelId)
    if (!price) continue
    merged[key] = {
      input_per_mtok_usd: price.inputPerMtokCny! / safeRate,
      output_per_mtok_usd: price.outputPerMtokCny! / safeRate,
      cached_per_mtok_usd: price.cachedPerMtokCny! / safeRate,
    }
  }
  for (const [key, custom] of Object.entries(customPrices)) {
    const normKey = key.includes('/')
      ? modelPriceKey(key.slice(0, key.indexOf('/')), key.slice(key.indexOf('/') + 1))
      : key
    if (custom.billing_mode === 'plan') {
      delete merged[key]
      delete merged[normKey]
      continue
    }
    const isCny = custom.currency === 'CNY'
    const entry: PriceEntry = isCny
      ? {
          input_per_mtok_usd: (custom.input_per_mtok_cny ?? custom.input_per_mtok_usd) / safeRate,
          output_per_mtok_usd: (custom.output_per_mtok_cny ?? custom.output_per_mtok_usd) / safeRate,
          cached_per_mtok_usd: (custom.cached_per_mtok_cny ?? custom.cached_per_mtok_usd) / safeRate,
        }
      : {
          input_per_mtok_usd: custom.input_per_mtok_usd,
          output_per_mtok_usd: custom.output_per_mtok_usd,
          cached_per_mtok_usd: custom.cached_per_mtok_usd,
        }
    merged[key] = entry
    if (normKey !== key) merged[normKey] = entry
  }
  for (const { providerId, modelId } of models) {
    const key = providerId + '/' + modelId
    const normalized = merged[modelPriceKey(providerId, modelId)]
    if (normalized && !merged[key]) merged[key] = normalized
  }
  return merged
}

/**
 * 请求预占只查账本、本次请求和在途预占涉及的模型。
 * 每次都用最新配置合并，沿用完整表的渠道、汇率、别名与包月处理。
 */
export function buildUsagePriceTable(
  customPrices: ExtendedPriceTable,
  models: readonly { providerId: string; modelId: string }[],
  usdToCnyRate?: number,
  officialCatalog: OfficialPriceCatalog = loadPiAiPriceCatalog(),
): PriceTable {
  const selected = new Map<string, OfficialModelCatalogEntry>()
  const needed = new Set(models.map(model => modelPriceKey(model.providerId, model.modelId)))
  for (const key of needed) {
    const entry = officialCatalog.get(key)
    if (entry) selected.set(key, entry)
  }
  return buildEffectivePriceTable(customPrices, selected, usdToCnyRate, models)
}
