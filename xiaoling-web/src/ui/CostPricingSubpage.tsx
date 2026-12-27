import {
  formatPricePerMtokCny,
  type CostDashboardSnapshot,
  type CostModelPriceMutation,
  type CostPricingModelRow,
  type CostSettingsPatch,
  type PricingSource,
} from '@personal/cost-metering/contract'
import { useEffect, useState } from 'react'
import type { CostDashboardError } from '../store/cost-dashboard-store.ts'
import { TechnicalCodeDetails } from './TechnicalCodeDetails.tsx'


export interface CostPricingSubpageProps {
  snapshot: CostDashboardSnapshot
  variant: 'assistant' | 'workbench'
  saving: boolean
  saveError: CostDashboardError | null
  onSave: (patch: CostSettingsPatch, note?: string) => Promise<boolean>
  onClearSaveError: () => void
  onRefreshMeter?: () => void
}

function sourceBadgeLabel(source: PricingSource): string {
  switch (source) {
    case 'official': return '官方单价'
    case 'custom': return '自填'
    case 'per_image': return '按张计价'
    case 'plan': return '包月套餐'
    case 'unpriced': return '未定价'
  }
}

export function CostPricingSubpage(props: CostPricingSubpageProps) {
  const { snapshot, variant, saving, saveError } = props
  const assistant = variant === 'assistant'

  const [rateDraft, setRateDraft] = useState(() => snapshot.usdToCnyRate.toFixed(2))
  const [localError, setLocalError] = useState<string | null>(null)
  const [savedTip, setSavedTip] = useState<string | null>(null)
  const [pendingPolicy, setPendingPolicy] = useState<'warn' | 'block' | null>(null)
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [inDraft, setInDraft] = useState('')
  const [outDraft, setOutDraft] = useState('')
  const [cachedDraft, setCachedDraft] = useState('')

  useEffect(() => {
    setRateDraft(snapshot.usdToCnyRate.toFixed(2))
  }, [snapshot.usdToCnyRate])

  const cardClass = assistant
    ? 'a-surface a-border rounded-2xl border p-4 sm:p-5'
    : 'rounded-2xl border border-zinc-200 bg-white p-4 shadow-xs sm:p-5'
  const mutedClass = assistant ? 'a-text-2' : 'text-zinc-500'
  const subtleClass = assistant ? 'a-text-3' : 'text-zinc-400'
  const borderClass = assistant ? 'border-[var(--a-border)]' : 'border-zinc-200/80'
  const inputClass = assistant
    ? 'a-surface a-text rounded-[10px] border border-[var(--a-border-strong)] px-2.5 py-1 text-[13px] tabular-nums focus:outline-none'
    : 'rounded-[10px] border border-zinc-300 bg-white px-2.5 py-1 text-[13px] text-zinc-900 tabular-nums focus:border-zinc-500 focus:outline-none'
  const btnClass = assistant
    ? 'a-surface a-text a-hover rounded-[10px] border border-[var(--a-border-strong)] px-3 py-1 text-[13px] transition-colors disabled:opacity-45'
    : 'rounded-[10px] border border-zinc-300 bg-white px-3 py-1 text-[13px] text-zinc-800 transition-colors hover:bg-zinc-50 disabled:opacity-45'
  const priBtnClass = assistant
    ? 'a-primary rounded-[10px] px-3 py-1 text-[13px] font-medium transition-opacity hover:opacity-90 disabled:opacity-45'
    : 'rounded-[10px] bg-zinc-900 px-3 py-1 text-[13px] font-medium text-white transition-colors hover:bg-black disabled:opacity-45'

  const badgeClass = (source: PricingSource): string => {
    if (source === 'unpriced') {
      return assistant
        ? 'a-warn inline-block whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px]'
        : 'inline-block whitespace-nowrap rounded-full border border-amber-300/70 bg-amber-50 px-2 py-0.5 text-[11px] text-amber-800'
    }
    return assistant
      ? 'a-surface-2 a-text-2 a-border inline-block whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px]'
      : 'inline-block whitespace-nowrap rounded-full border border-zinc-200 bg-zinc-100 px-2 py-0.5 text-[11px] text-zinc-600'
  }

  const startEditRow = (row: CostPricingModelRow) => {
    setLocalError(null)
    setSavedTip(null)
    props.onClearSaveError()
    setEditingKey(`${row.providerId}/${row.modelId}`)
    setInDraft(row.inputPerMtokCny !== null ? formatPricePerMtokCny(row.inputPerMtokCny) : '')
    setOutDraft(row.outputPerMtokCny !== null ? formatPricePerMtokCny(row.outputPerMtokCny) : '')
    setCachedDraft(row.cachedPerMtokCny !== null ? formatPricePerMtokCny(row.cachedPerMtokCny) : '')
  }

  const savePolicy = async (next: 'warn' | 'block') => {
    setLocalError(null)
    setSavedTip(null)
    props.onClearSaveError()
    setPendingPolicy(next)
    try {
      if (await props.onSave({ unpricedModelCostPolicy: next })) {
        setSavedTip(next === 'warn' ? '未定价模型已设为提醒放行。' : '未定价模型已设为严格拦截。')
        props.onRefreshMeter?.()
      }
    } finally {
      setPendingPolicy(null)
    }
  }

  const saveRate = async () => {
    setLocalError(null)
    setSavedTip(null)
    props.onClearSaveError()
    const parsed = Number(rateDraft.trim())
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setLocalError('汇率请填写大于 0 的数字，例如 7.20。')
      return
    }
    const ok = await props.onSave({ usdToCnyRate: parsed }, `修改汇率：1 美元 = ${parsed.toFixed(2)} 元`)
    if (ok) {
      setSavedTip(`汇率已更新为 1 美元 = ${parsed.toFixed(2)} 元，历史金额已重算。`)
      props.onRefreshMeter?.()
    }
  }

  const saveRowCny = async (row: CostPricingModelRow) => {
    setLocalError(null)
    setSavedTip(null)
    props.onClearSaveError()
    const inVal = Number(inDraft.trim())
    const outVal = Number(outDraft.trim())
    const cachedText = cachedDraft.trim()
    const cachedVal = cachedText.length === 0 ? inVal : Number(cachedText)
    if (
      inDraft.trim().length === 0 || !Number.isFinite(inVal) || inVal < 0
      || outDraft.trim().length === 0 || !Number.isFinite(outVal) || outVal < 0
      || !Number.isFinite(cachedVal) || cachedVal < 0
    ) {
      setLocalError('读入与写出单价请填写非负数字（元 / 百万 token），缓存命中可留空。')
      return
    }
    const mutation: CostModelPriceMutation = {
      providerId: row.providerId,
      modelId: row.modelId,
      mode: 'cny',
      inputPerMtokCny: inVal,
      outputPerMtokCny: outVal,
      cachedPerMtokCny: cachedVal,
    }
    const ok = await props.onSave({ modelPrices: [mutation] }, `设置模型 ${row.providerId}/${row.modelId} 人民币单价`)
    if (ok) {
      setEditingKey(null)
      setSavedTip(`已保存「${row.modelName}」单价，历史花费已按新单价重算。`)
      props.onRefreshMeter?.()
    }
  }

  const saveRowPlan = async (row: CostPricingModelRow) => {
    setLocalError(null)
    setSavedTip(null)
    props.onClearSaveError()
    const ok = await props.onSave(
      { modelPrices: [{ providerId: row.providerId, modelId: row.modelId, mode: 'plan' }] },
      `标记模型 ${row.providerId}/${row.modelId} 为包月套餐`,
    )
    if (ok) {
      setEditingKey(null)
      setSavedTip(`已将「${row.modelName}」标成包月套餐，只统计用量、不算钱。`)
      props.onRefreshMeter?.()
    }
  }

  const resetRow = async (row: CostPricingModelRow) => {
    setLocalError(null)
    setSavedTip(null)
    props.onClearSaveError()
    const ok = await props.onSave(
      { modelPrices: [{ providerId: row.providerId, modelId: row.modelId, mode: 'reset' }] },
      `恢复模型 ${row.providerId}/${row.modelId} 默认单价`,
    )
    if (ok) {
      setEditingKey(null)
      setSavedTip(row.isCustomModel ? `已清除「${row.modelName}」的自定义单价。` : `已恢复「${row.modelName}」官方单价。`)
      props.onRefreshMeter?.()
    }
  }

  return (
    <div data-testid="cost-pricing-subpage" className="space-y-4">
      <div className="mb-1">
        <h1 className="text-[26px] font-semibold tracking-tight">单价与汇率</h1>
        <p className={`mt-0.5 text-sm ${mutedClass}`}>
          用来把用量换算成钱。内置模型用官方单价，自己加的模型可以手动填。
        </p>
      </div>

      {localError !== null ? (
        <div
          role="alert"
          data-testid="cost-pricing-local-error"
          className={assistant ? 'a-err-banner rounded-xl border px-3.5 py-2.5 text-[13px]' : 'rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-[13px] text-red-900'}
        >
          {localError}
        </div>
      ) : null}

      {saveError !== null ? (
        <div
          role="alert"
          data-testid="cost-pricing-save-error"
          className={assistant ? 'a-err-banner space-y-1.5 rounded-xl border px-3.5 py-2.5 text-[13px]' : 'space-y-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-[13px] text-red-900'}
        >
          <div>{saveError.message}</div>
          <TechnicalCodeDetails code={saveError.code} testId="cost-pricing-save-error-code" />
        </div>
      ) : null}

      {savedTip !== null ? (
        <div
          role="status"
          data-testid="cost-pricing-saved-tip"
          className={`rounded-xl border px-3.5 py-2 text-[13px] ${borderClass} ${assistant ? 'a-surface-2 a-text' : 'bg-emerald-50/70 text-emerald-900'}`}
        >
          {savedTip}
        </div>
      ) : null}

      <section data-testid="cost-unpriced-policy-card" className={cardClass}>
        <fieldset disabled={saving || pendingPolicy !== null}>
          <legend className="text-[15px] font-semibold">未定价模型</legend>
          <p className={mutedClass + ' mt-1 text-[13px] leading-relaxed'}>
            仅在开启全局费用上限时生效。提醒放行的请求不计入金额估算，严格拦截时需先填写单价。包月套餐不受影响。
          </p>
          <div className="mt-2 flex flex-wrap gap-x-6">
            {(['warn', 'block'] as const).map(policy => (
              <label key={policy} className="flex min-h-11 items-center gap-2 text-sm">
                <input type="radio" name="unpriced-policy" value={policy}
                  checked={(pendingPolicy ?? snapshot.unpricedModelCostPolicy ?? 'warn') === policy}
                  onChange={() => void savePolicy(policy)} />
                {policy === 'warn' ? '提醒放行（默认）' : '严格拦截'}
              </label>
            ))}
          </div>
        </fieldset>
      </section>

      {/* 汇率卡 */}
      <section data-testid="cost-rate-card" className={cardClass}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <h3 className="text-[15px] font-semibold">汇率</h3>
          <span data-testid="cost-config-version" className={`text-xs tabular-nums ${subtleClass}`}>
            配置版本 v{snapshot.guardrailConfigVersion}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>1 美元 =</span>
          <input
            type="text"
            inputMode="decimal"
            aria-label="美元兑人民币汇率"
            data-testid="cost-rate-input"
            value={rateDraft}
            onChange={(event) => setRateDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void saveRate()
            }}
            className={`${inputClass} w-[88px]`}
          />
          <span>元</span>
          <button
            type="button"
            data-testid="cost-rate-save"
            disabled={saving}
            onClick={() => void saveRate()}
            className={priBtnClass}
          >
            {saving ? '保存中…' : '保存'}
          </button>
          <span className={`text-xs ${subtleClass}`}>
            官方单价多是美元，按这个汇率换成人民币显示。
          </span>
        </div>
      </section>

      {/* 模型单价表 */}
      <section data-testid="cost-prices-table-card" className={cardClass}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <h3 className="text-[15px] font-semibold">模型单价</h3>
          <span className={`text-xs ${subtleClass}`}>元 / 百万 token</span>
        </div>

        {snapshot.pricingRows.length === 0 ? (
          <p className={`py-6 text-center text-sm ${mutedClass}`}>暂时还没有已配置或使用过的模型。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr className={`border-b text-left text-xs font-medium ${borderClass} ${subtleClass}`}>
                  <th className="px-2 py-2 font-medium">模型</th>
                  <th className="whitespace-nowrap px-2 py-2 font-medium">读入</th>
                  <th className="whitespace-nowrap px-2 py-2 font-medium">写出</th>
                  <th className="hidden whitespace-nowrap px-2 py-2 font-medium sm:table-cell">缓存命中</th>
                  <th className="hidden whitespace-nowrap px-2 py-2 font-medium sm:table-cell">来源</th>
                  <th className="px-2 py-2 text-right font-medium" />
                </tr>
              </thead>
              <tbody>
                {snapshot.pricingRows.map((row) => {
                  const rowKey = `${row.providerId}/${row.modelId}`
                  const isEditing = editingKey === rowKey
                  const displayName = row.isCustomModel && !row.modelName.includes('自己添加')
                    ? `${row.modelName}（自己添加）`
                    : row.modelName

                  if (isEditing) {
                    return (
                      <tr
                        key={rowKey}
                        data-testid={`cost-price-row-editing-${rowKey}`}
                        className={`border-b align-top ${borderClass}`}
                      >
                        <td className="px-2 py-2.5 font-medium">
                          <div className="max-w-[180px] truncate" title={displayName}>{displayName}</div>
                          <div className={`text-[11px] ${subtleClass}`}>{rowKey}</div>
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="text"
                            inputMode="decimal"
                            aria-label={`${row.modelName} 读入单价`}
                            data-testid="cost-price-input-in"
                            value={inDraft}
                            onChange={(event) => setInDraft(event.target.value)}
                            placeholder="读入"
                            className={`${inputClass} w-[72px]`}
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="text"
                            inputMode="decimal"
                            aria-label={`${row.modelName} 写出单价`}
                            data-testid="cost-price-input-out"
                            value={outDraft}
                            onChange={(event) => setOutDraft(event.target.value)}
                            placeholder="写出"
                            className={`${inputClass} w-[72px]`}
                          />
                        </td>
                        <td className="hidden px-2 py-2 sm:table-cell">
                          <input
                            type="text"
                            inputMode="decimal"
                            aria-label={`${row.modelName} 缓存命中单价`}
                            data-testid="cost-price-input-cached"
                            value={cachedDraft}
                            onChange={(event) => setCachedDraft(event.target.value)}
                            placeholder="可空"
                            className={`${inputClass} w-[72px]`}
                          />
                        </td>
                        <td colSpan={2} className="px-2 py-2 text-right">
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            <button
                              type="button"
                              data-testid="cost-price-save"
                              disabled={saving}
                              onClick={() => void saveRowCny(row)}
                              className={priBtnClass}
                            >
                              保存
                            </button>
                            <button
                              type="button"
                              data-testid="cost-price-cancel"
                              disabled={saving}
                              onClick={() => setEditingKey(null)}
                              className={btnClass}
                            >
                              取消
                            </button>
                          </div>
                          <div className={`mt-1.5 flex flex-wrap items-center justify-end gap-2 text-[11.5px] ${subtleClass}`}>
                            <button
                              type="button"
                              data-testid="cost-price-mark-plan"
                              disabled={saving}
                              onClick={() => void saveRowPlan(row)}
                              className="underline underline-offset-2 hover:opacity-80"
                            >
                              标成包月套餐
                            </button>
                            {row.hasOverride ? (
                              <button
                                type="button"
                                data-testid="cost-price-reset"
                                disabled={saving}
                                onClick={() => void resetRow(row)}
                                className="underline underline-offset-2 hover:opacity-80"
                              >
                                {row.isCustomModel ? '清除单价' : '恢复官方单价'}
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    )
                  }

                  const isPerImage = row.perImageUsd !== null && row.pricingSource !== 'plan'
                  const effectiveBadgeLabel = isPerImage ? '按张计价' : row.pricingBasis === 'builtin_reference' ? '参考价' : sourceBadgeLabel(row.pricingSource)
                  const effectiveBadgeClass = isPerImage ? badgeClass('official') : badgeClass(row.pricingSource)

                  return (
                    <tr
                      key={rowKey}
                      data-testid={`cost-price-row-${rowKey}`}
                      data-pricing-source={isPerImage ? 'per_image' : row.pricingSource}
                      className={`border-b last:border-b-0 ${borderClass}`}
                    >
                      <td className="px-2 py-2.5">
                        <div className="max-w-[145px] truncate font-medium sm:max-w-[260px]" title={displayName}>
                          {displayName}
                        </div>
                        <div className={`mt-0.5 max-w-[145px] text-[11px] [overflow-wrap:anywhere] sm:max-w-[260px] ${subtleClass}`}>{rowKey}</div>
                        {row.priceNote !== null && row.priceNote !== undefined ? (
                          <div data-testid={`cost-price-note-${rowKey}`} title={row.priceNote} className={`mt-0.5 text-[11px] ${subtleClass}`}>
                            {row.pricingBasis === 'builtin_reference' ? row.priceNote : '高峰价 · 闲时半价'}
                          </div>
                        ) : null}
                        <div className="mt-1 sm:hidden">
                          <span className={effectiveBadgeClass}>{effectiveBadgeLabel}</span>
                        </div>
                      </td>
                      {isPerImage ? (
                        <>
                          <td colSpan={2} className="whitespace-nowrap px-2 py-2.5 tabular-nums">
                            约 ¥{(row.perImageUsd! * snapshot.usdToCnyRate).toFixed(2)} / 张
                          </td>
                          <td className="hidden whitespace-nowrap px-2 py-2.5 tabular-nums sm:table-cell">—</td>
                        </>
                      ) : (
                        <>
                          <td className="whitespace-nowrap px-2 py-2.5 tabular-nums">{formatPricePerMtokCny(row.inputPerMtokCny)}</td>
                          <td className="whitespace-nowrap px-2 py-2.5 tabular-nums">{formatPricePerMtokCny(row.outputPerMtokCny)}</td>
                          <td className="hidden whitespace-nowrap px-2 py-2.5 tabular-nums sm:table-cell">{formatPricePerMtokCny(row.cachedPerMtokCny)}</td>
                        </>
                      )}
                      <td className="hidden whitespace-nowrap px-2 py-2.5 sm:table-cell">
                        <span className={effectiveBadgeClass}>{effectiveBadgeLabel}</span>
                      </td>
                      <td className="whitespace-nowrap px-2 py-2.5 text-right">
                        {isPerImage ? (
                          <span className={`text-xs ${subtleClass}`}>自动</span>
                        ) : row.pricingSource === 'unpriced' ? (
                          <button
                            type="button"
                            data-testid={`cost-price-edit-${rowKey}`}
                            onClick={() => startEditRow(row)}
                            className={`${btnClass} whitespace-nowrap`}
                          >
                            填写
                          </button>
                        ) : (
                          <button
                            type="button"
                            data-testid={`cost-price-edit-${rowKey}`}
                            onClick={() => startEditRow(row)}
                            className="whitespace-nowrap text-xs underline underline-offset-2 hover:opacity-80"
                          >
                            改
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

        <p className={`mt-3 text-[11.5px] leading-relaxed ${subtleClass}`}>
          DeepSeek 直连按官方人民币分时价计费。第三方渠道优先采用本渠道的官方美元单价，目录未收录的 DeepSeek 模型才按人民币分时价估算。分时价按北京时间计算，工作日 9–12 点、14–18 点为高峰，其余时段半价。
          标为「包月」的模型只统计用量。自填人民币单价优先，汇率变化不影响该单价。修改单价或汇率后，历史花费会立即重算。
        </p>
      </section>
    </div>
  )
}
