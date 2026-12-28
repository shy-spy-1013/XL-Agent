import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_GUARDRAIL_CONFIG } from '../../packages/core-services/guardrails/src/index.ts'
import {
  CostMeteringService, buildEffectivePriceTable, buildUsagePriceTable, createEmptySessionMeterSnapshot,
  formatCompactTokenCount, formatPricePerMtokCny, formatTokenInt, formatYuan2, getPiAiCatalogDiagnostics,
  loadPiAiPriceCatalog, type ExtendedPriceTable, type OfficialModelCatalogEntry,
} from '../../packages/core-services/cost-metering/src/index.ts'

const entry = (providerId: string, modelId: string): OfficialModelCatalogEntry => ({
  providerId, modelId, name: modelId, inputPerMtokUsd: 2, outputPerMtokUsd: 3, cachedPerMtokUsd: 1,
  cacheWritePerMtokUsd: 0, contextWindow: 32000,
})
const usd = { input_per_mtok_usd: 3, output_per_mtok_usd: 2, cached_per_mtok_usd: 1 }
const sample = { providerId: 'sample', modelId: 'main' }
const fixed = { sessionId: 'session', mode: 'assistant' as const, ...sample }

describe('请求预占与会话费用', () => {
  it('只为本次涉及的模型查目录，不遍历无关条目', () => {
    const catalog = new Map([['sample/main', entry('sample', 'main')], ['other/model', entry('other', 'model')]])
    const scan = vi.spyOn(catalog, 'entries')
    const values = vi.spyOn(catalog, 'values')
    const get = vi.spyOn(catalog, 'get')
    const table = buildUsagePriceTable({}, [sample, sample, { ...sample, providerId: 'Sample' }], 7, catalog)
    expect(scan).not.toHaveBeenCalled()
    expect(values).not.toHaveBeenCalled()
    expect(get).toHaveBeenCalledOnce()
    expect(table['sample/main']).toEqual(table['Sample/main'])
    expect(table['sample/main']?.input_per_mtok_usd).toBe(2)
    expect(table['other/model']).toBeUndefined()
  })

  it('内置目录逐项与完整表相同，包含大小写别名和内含斜线的模型名', () => {
    const catalog = loadPiAiPriceCatalog()
    expect(getPiAiCatalogDiagnostics().entryCount).toBe(catalog.size)
    const models = [...catalog.values(), entry('Example', 'nested/model'), entry('Alias', 'deepseek-v4-pro')]
    const full = buildEffectivePriceTable({}, catalog, 7.2, models)
    for (let i = 0; i < models.length; i += 25) {
      const group = models.slice(i, i + 25)
      const selected = buildUsagePriceTable({}, group, 7.2, catalog)
      for (const { providerId, modelId } of group) {
        const key = providerId + '/' + modelId
        expect(selected[key], key).toEqual(full[key])
      }
    }
  })

  it.each([6.5, 8, Number.NaN])('保留手填价、包月、未定价、直连与渠道的优先级，汇率 %s', rate => {
    const models = [
      entry('deepseek', 'deepseek-flash'), entry('channel', 'deepseek-v4-pro'),
      entry('Sample', 'cny'), entry('other', 'plan'), entry('alias', 'deepseek-v4-pro'),
      entry('empty', 'unknown'), entry('sample', 'usd'),
    ]
    const catalog = new Map(models.slice(0, 4).map(m => [m.providerId.toLowerCase() + '/' + m.modelId, m]))
    const custom: ExtendedPriceTable = {
      'sample/cny': { ...usd, currency: 'CNY', input_per_mtok_cny: 13 },
      'sample/usd': usd, 'other/plan': { ...usd, billing_mode: 'plan' },
    }
    const full = buildEffectivePriceTable(custom, catalog, rate, models)
    const selected = buildUsagePriceTable(custom, models, rate, catalog)
    for (const model of models) {
      const key = model.providerId + '/' + model.modelId
      expect(selected[key], key).toEqual(full[key])
    }
    expect(selected['channel/deepseek-v4-pro']?.input_per_mtok_usd).toBe(2)
    expect(selected['other/plan']).toBeUndefined()
    expect(selected['empty/unknown']).toBeUndefined()
  })

  it('同一快照只查一次相同模型，下次快照立即反映单价调整', () => {
    let price = 4
    const rows = Array.from({ length: 100 }, (_, i) => ({
      ...sample, taskId: null, sessionId: fixed.sessionId, turnId: String(i),
      inputTokens: 10000, outputTokens: 0, cachedTokens: 0, reasoningTokens: 0,
      extras: null, mark: 'exact', createdAt: 1700000000000 + i,
    }))
    const meter = new CostMeteringService({
      officialCatalog: new Map(), listSessionUsage: () => rows,
      getGuardrailConfig: () => ({
        ...DEFAULT_GUARDRAIL_CONFIG, prices: { 'sample/main': { ...usd, input_per_mtok_usd: price } },
      }),
    })
    const lookup = vi.spyOn(meter, 'resolveModelPricing')
    const first = meter.getSessionMeterSnapshotSync(fixed)
    expect(first.sessionCost).toMatchObject({ totalCalls: 100, totalTokens: 1000000, totalCostUsd: 4 })
    expect(lookup).toHaveBeenCalledOnce()
    price = 7
    expect(meter.getSessionMeterSnapshotSync(fixed).sessionCost.totalCostUsd).toBe(7)
    expect(lookup).toHaveBeenCalledTimes(2)
  })

  it('零用量时，区分未知单价与已知单价，不把未知费用显示为零', () => {
    const empty = { ...fixed, modelName: 'demo', thresholds: null, contextWindow: null, updatedAt: 1 }
    for (const pricingSource of ['official', 'custom', 'per_image', 'plan', 'unpriced'] as const) {
      const snap = createEmptySessionMeterSnapshot({ ...empty, pricingSource })
      expect(snap.sessionCost.totalCostCny).toBe(['plan', 'unpriced'].includes(pricingSource) ? null : 0)
      expect(snap.percent).toBeNull()
      expect(snap.breakdown.every(row => row.tokens === 0)).toBe(true)
    }
    expect(formatPricePerMtokCny(null)).toBe('—')
    expect(formatPricePerMtokCny(0)).toBe('0.00')
    expect(formatPricePerMtokCny(0.015)).toBe('0.015')
    expect(formatPricePerMtokCny(0.1)).toBe('0.10')
    expect(formatYuan2(1.757)).toBe('¥1.76')
    expect(formatYuan2(NaN)).toBe('¥0.00')
  })

  it('读入量在万位和百万位切换单位，负数和非有限值不出现在页面', () => {
    expect([9999, 10000, 15300, 12000000, Infinity].map(formatCompactTokenCount))
      .toEqual(['9,999', '1 万', '1.5 万', '1,200 万', '0'])
    expect([12345.6, -1, NaN].map(formatTokenInt)).toEqual(['12,346', '0', '0'])
  })
})
