import type { SearchProviderTestResponse, SearchProviderView } from '@personal/event-bus/board-contract'
import { useEffect, useRef, useState } from 'react'
import { rpc } from '../protocol/rpc.ts'
import { TechnicalCodeDetails } from './TechnicalCodeDetails.tsx'
import { redactSecretText, registerSecretDigests } from './secret-redaction.ts'


type ProviderId = SearchProviderView['provider']

/** 错误提示结构：主文案只给人话；原始错误码 / 上游原文默认折叠。 */
interface SearchNotice {
  kind: 'ok' | 'error' | 'info'
  text: string
  code?: string
  message?: string
}

/** 把上游错误安全收进「技术细节」：先脱敏，再拆 code / message。 */
function failureNotice(
  text: string,
  raw: string,
  fallbackCode: string,
  submittedSecrets: readonly string[],
): SearchNotice {
  const sanitized = redactSecretText(raw, submittedSecrets)
  const matched = /^([^：:]{1,60})[：:]\s*([\s\S]*)$/u.exec(sanitized)
  return matched === null
    ? { kind: 'error', text, code: fallbackCode, message: sanitized }
    : { kind: 'error', text, code: matched[1]!, message: matched[2]! }
}

export const PROVIDER_OPTIONS: Array<{ id: ProviderId; label: string; hint: string }> = [
  { id: 'deepseek', label: 'DeepSeek 搜索（官方直连 · 推荐）', hint: '直接调用 DeepSeek Search API，自动复用模型已配的官方 Key；按成功次数计费（约 5 元 / 1,000 次）' },
  { id: 'bocha', label: '博查 AI 搜索（国内直连）', hint: '中文新闻更新快，支持近一天 / 近一周时效' },
  { id: 'tavily', label: 'Tavily 搜索', hint: '海外服务，需可访问外网' },
  { id: 'duckduckgo', label: '默认免费搜索（无需配置密钥）', hint: '无需密钥、不用配置；部分中文实时新闻可能较旧' },
]

/** 状态文案（纯函数，单测可直接锁文案诚实性）。 */
export function sourceText(status: { configured: boolean; source: 'env' | 'file' | 'shared' | 'none'; maskedHint: string | null }): string {
  if (!status.configured) return '未配置'
  if (status.source === 'shared') {
    return status.maskedHint === null
      ? '已配置（复用 DeepSeek 模型凭证）'
      : `已配置（复用 DeepSeek 模型凭证 · ${status.maskedHint}）`
  }
  const where = status.source === 'env' ? '环境变量' : status.source === 'file' ? '仅本机受限文件保存（仅当前系统账户可读）' : '已配置'
  return status.maskedHint === null ? `已配置（${where}）` : `已配置（${where} · ${status.maskedHint}）`
}

export function SearchProviderCard(props: { audience?: 'workbench' | 'assistant' }) {
  const audience = props.audience ?? 'workbench'
  const [view, setView] = useState<SearchProviderView | null>(null)
  const [provider, setProvider] = useState<ProviderId>('deepseek')
  const [deepseekKey, setDeepseekKey] = useState('')
  const [bochaKey, setBochaKey] = useState('')
  const [tavilyKey, setTavilyKey] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [notice, setNotice] = useState<SearchNotice | null>(null)
  /** 读 / 写请求序号：只有最新一次操作的响应允许落 UI。 */
  const operationSeq = useRef(0)
  /** 配置修订号：用户改选择 / 保存成功后推进，作废在途的旧测试回执。 */
  const configRevision = useRef(0)
  /** 测试请求序号：防止旧测试回执覆盖新测试或保存结果。 */
  const testSeq = useRef(0)

  function invalidateTest(): void {
    configRevision.current += 1
    testSeq.current += 1
    setTesting(false)
  }

  function applyView(next: SearchProviderView): void {
    setView(next)
    setProvider(next.provider)
    configRevision.current += 1
    testSeq.current += 1
    setTesting(false)
  }

  async function load(): Promise<void> {
    const seq = operationSeq.current + 1
    operationSeq.current = seq
    setLoading(true)
    try {
      const outcome = await rpc<SearchProviderView>('bus/searchProviderGet')
      if (seq !== operationSeq.current) return
      if (!outcome.ok) {
        setView(null)
        setNotice(failureNotice(
          '读取联网搜索设置失败，请点「重新加载」再试。',
          `${outcome.error?.code ?? 'search/provider-get'}: ${outcome.error?.message ?? `HTTP ${outcome.status}`}`,
          'search/provider-get',
          [deepseekKey, bochaKey, tavilyKey],
        ))
        return
      }
      applyView(outcome.value)
      setNotice(null)
    } catch (error) {
      if (seq !== operationSeq.current) return
      setView(null)
      setNotice(failureNotice(
        '读取联网搜索设置失败，请点「重新加载」再试。',
        error instanceof Error ? error.message : String(error),
        'search/provider-get',
        [deepseekKey, bochaKey, tavilyKey],
      ))
    } finally {
      if (seq === operationSeq.current) setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  async function save(): Promise<void> {
    if (saving || loading || view === null) return
    registerSecretDigests([deepseekKey, bochaKey, tavilyKey])
    // 保存开始即作废在途测试回执：旧测试结果绝不能覆盖保存后的新状态。
    configRevision.current += 1
    testSeq.current += 1
    setTesting(false)
    const seq = operationSeq.current + 1
    operationSeq.current = seq
    setSaving(true)
    setNotice(null)
    try {
      const outcome = await rpc<SearchProviderView>('bus/searchProviderSave', {
        input: {
          provider,
          deepseekApiKey: deepseekKey,
          bochaApiKey: bochaKey,
          tavilyApiKey: tavilyKey,
        },
      })
      if (seq !== operationSeq.current) return
      if (!outcome.ok) {
        // 失败保留用户输入（只剩新密钥的草稿），绝不偷偷清空。
        setNotice(failureNotice(
          '保存没有成功：请检查密钥填写后重试。',
          `${outcome.error?.code ?? 'search/provider-save'}: ${outcome.error?.message ?? `HTTP ${outcome.status}`}`,
          'search/provider-save',
          [deepseekKey, bochaKey, tavilyKey],
        ))
        return
      }
      applyView(outcome.value)
      setDeepseekKey('')
      setBochaKey('')
      setTavilyKey('')
      setNotice({ kind: 'ok', text: '已保存：新密钥不会在页面回显，下一次搜索立即生效。' })
    } catch (error) {
      if (seq !== operationSeq.current) return
      setNotice(failureNotice(
        '保存没有成功：请检查密钥填写后重试。',
        error instanceof Error ? error.message : String(error),
        'search/provider-save',
        [deepseekKey, bochaKey, tavilyKey],
      ))
    } finally {
      if (seq === operationSeq.current) setSaving(false)
    }
  }

  async function test(): Promise<void> {
    if (testing || loading || saving) return
    if (view === null) {
      setNotice({ kind: 'info', text: '搜索配置还没加载出来：请先点「重新加载」，再测试连接。' })
      return
    }
    /**
     * 「测试连接」只针对**已保存**的配置：改选引擎 / 输入了新 Key 但还没保存时，
     * 测的是旧配置，必须明确提示先保存，绝不给出误导性的「连接成功」。
     */
    const dirty = provider !== view.provider || deepseekKey.trim().length > 0 || bochaKey.trim().length > 0 || tavilyKey.trim().length > 0
    if (dirty) {
      setNotice({ kind: 'info', text: '配置还没保存：请先点「保存配置」，再测试连接（测试只针对已保存的配置）。' })
      return
    }
    if (provider === 'duckduckgo') {
      setNotice({ kind: 'info', text: '默认免费搜索引擎无需密钥，也不需要测试连接；如需体验更好搜索请选 DeepSeek 搜索或博查。' })
      return
    }
    const seq = testSeq.current + 1
    testSeq.current = seq
    const revision = configRevision.current
    setTesting(true)
    setNotice(null)
    try {
      const outcome = await rpc<SearchProviderTestResponse>('bus/searchProviderTest')
      // 旧回执 / 用户已改配置 / 已重新保存：一律丢弃，不覆盖更新后的状态。
      if (seq !== testSeq.current || revision !== configRevision.current) return
      if (!outcome.ok) {
        setNotice(failureNotice(
          '测试连接失败：请检查密钥与网络后重试。',
          `${outcome.error?.code ?? 'search/provider-test'}: ${outcome.error?.message ?? `HTTP ${outcome.status}`}`,
          'search/provider-test',
          [deepseekKey, bochaKey, tavilyKey],
        ))
        return
      }
      const result = outcome.value
      if (!result.ok) {
        setNotice(failureNotice(
          '测试没有通过：请检查密钥是否正确、网络是否可用。',
          result.message,
          'search/test-failed',
          [deepseekKey, bochaKey, tavilyKey],
        ))
        return
      }
      setNotice({ kind: 'ok', text: redactSecretText(result.message, [deepseekKey, bochaKey, tavilyKey]) })
    } catch (error) {
      if (seq !== testSeq.current || revision !== configRevision.current) return
      setNotice(failureNotice(
        '测试连接失败：请检查密钥与网络后重试。',
        error instanceof Error ? error.message : String(error),
        'search/provider-test',
        [deepseekKey, bochaKey, tavilyKey],
      ))
    } finally {
      if (seq === testSeq.current) setTesting(false)
    }
  }

  const assistant = audience === 'assistant'
  return (
    <section
      data-testid="search-provider-card"
      className={assistant
        ? 'a-card rounded-2xl p-5'
        : 'rounded-2xl border border-zinc-200 bg-white p-3 shadow-sm sm:p-4'}
    >
      <header className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className={`text-sm ${assistant ? 'font-medium a-text' : 'font-semibold text-zinc-900'}`}>联网搜索</h2>
          <p className={`mt-0.5 leading-relaxed ${assistant ? 'text-xs a-text-2' : 'text-[11px] text-zinc-500'}`}>
            {assistant
              ? '让助手查今天 / 近期的网页资讯。推荐 DeepSeek 搜索（自动复用官方模型 Key）或博查。'
              : '让助手查今天 / 近期的网页资讯。推荐 DeepSeek 搜索（自动复用官方模型 Key）或博查。'}
          </p>
        </div>
        <span className={assistant ? 'a-surface-2 a-text-2 rounded-full px-2 py-0.5 text-[11px]' : 'rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] text-zinc-500'}>可选</span>
      </header>

      {loading ? (
        <p data-testid="search-provider-loading" className={`mt-3 text-xs ${assistant ? 'a-text-2' : 'text-zinc-500'}`}>正在读取搜索设置…</p>
      ) : null}

      <label className={`mt-3 flex flex-col gap-1.5 text-xs ${assistant ? 'a-text-2' : 'text-[11px] font-medium text-zinc-600'}`}>
        默认搜索引擎
        <select
          data-testid="search-provider-select"
          value={provider}
          disabled={loading || saving || view === null}
          onChange={(event) => {
            invalidateTest()
            setProvider(event.target.value as ProviderId)
          }}
          className={assistant
            ? 'a-border a-surface-2 a-text h-11 w-full rounded-xl border px-3.5 text-sm focus:border-[var(--a-border-strong)] focus:outline-none disabled:opacity-60'
            : 'w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-2 text-sm text-zinc-900 focus:border-zinc-500 focus:outline-none disabled:opacity-60'}
        >
          {PROVIDER_OPTIONS.map((option) => (
            <option key={option.id} value={option.id}>{option.label}</option>
          ))}
        </select>
      </label>
      <p className={`mt-1 text-[11px] ${assistant ? 'a-text-3' : 'text-[10px] text-zinc-400'}`}>
        {PROVIDER_OPTIONS.find((option) => option.id === provider)?.hint ?? ''}
      </p>

      <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className={assistant ? 'a-surface-2 a-border min-w-0 rounded-xl border p-3 sm:col-span-2' : 'min-w-0 rounded-xl border border-zinc-200 bg-zinc-50 p-2.5 sm:col-span-2'}>
          <p className={`text-xs font-medium ${assistant ? 'a-text' : 'text-[11px] text-zinc-700'}`}>DeepSeek 官方搜索</p>
          <p data-testid="search-provider-status-deepseek" className={`mt-0.5 min-w-0 [overflow-wrap:anywhere] text-[11px] ${assistant ? 'a-text-2' : 'text-zinc-500'}`}>
            {view === null ? '—' : sourceText(view.deepseek ?? { configured: false, source: 'none', maskedHint: null })}
          </p>
          <input
            data-testid="search-provider-deepseek-key"
            aria-label="DeepSeek 搜索密钥"
            type="password"
            autoComplete="new-password"
            value={deepseekKey}
            disabled={loading || saving || view === null}
            onChange={(event) => {
              invalidateTest()
              setDeepseekKey(event.target.value)
            }}
            placeholder={view?.deepseek?.configured === true ? '已可用（留空自动复用 / 保持不变）' : '可选：若上面已配 DeepSeek 模型会自动复用，也可单独粘贴 API Key'}
            className={assistant
              ? 'a-border a-surface a-text mt-2 h-10 w-full rounded-xl border px-3 text-xs placeholder:opacity-45 focus:border-[var(--a-border-strong)] focus:outline-none disabled:opacity-60'
              : 'mt-2 w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none disabled:opacity-60'}
          />
        </div>
        <div className={assistant ? 'a-surface-2 a-border min-w-0 rounded-xl border p-3' : 'min-w-0 rounded-xl border border-zinc-200 bg-zinc-50 p-2.5'}>
          <p className={`text-xs font-medium ${assistant ? 'a-text' : 'text-[11px] text-zinc-700'}`}>博查 Bocha</p>
          <p data-testid="search-provider-status-bocha" className={`mt-0.5 min-w-0 [overflow-wrap:anywhere] text-[11px] ${assistant ? 'a-text-2' : 'text-zinc-500'}`}>
            {view === null ? '—' : sourceText(view.bocha)}
          </p>
          <input
            data-testid="search-provider-bocha-key"
            aria-label="博查 搜索密钥"
            type="password"
            autoComplete="new-password"
            value={bochaKey}
            disabled={loading || saving || view === null}
            onChange={(event) => {
              invalidateTest()
              setBochaKey(event.target.value)
            }}
            placeholder={view?.bocha.configured === true ? '已保存（留空保持不变）' : '粘贴博查 API Key'}
            className={assistant
              ? 'a-border a-surface a-text mt-2 h-10 w-full rounded-xl border px-3 text-xs placeholder:opacity-45 focus:border-[var(--a-border-strong)] focus:outline-none disabled:opacity-60'
              : 'mt-2 w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none disabled:opacity-60'}
          />
        </div>
        <div className={assistant ? 'a-surface-2 a-border min-w-0 rounded-xl border p-3' : 'min-w-0 rounded-xl border border-zinc-200 bg-zinc-50 p-2.5'}>
          <p className={`text-xs font-medium ${assistant ? 'a-text' : 'text-[11px] text-zinc-700'}`}>Tavily</p>
          <p data-testid="search-provider-status-tavily" className={`mt-0.5 min-w-0 [overflow-wrap:anywhere] text-[11px] ${assistant ? 'a-text-2' : 'text-zinc-500'}`}>
            {view === null ? '—' : sourceText(view.tavily)}
          </p>
          <input
            data-testid="search-provider-tavily-key"
            aria-label="Tavily 搜索密钥"
            type="password"
            autoComplete="new-password"
            value={tavilyKey}
            disabled={loading || saving || view === null}
            onChange={(event) => {
              invalidateTest()
              setTavilyKey(event.target.value)
            }}
            placeholder={view?.tavily.configured === true ? '已保存（留空保持不变）' : '粘贴 Tavily API Key'}
            className={assistant
              ? 'a-border a-surface a-text mt-2 h-10 w-full rounded-xl border px-3 text-xs placeholder:opacity-45 focus:border-[var(--a-border-strong)] focus:outline-none disabled:opacity-60'
              : 'mt-2 w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none disabled:opacity-60'}
          />
        </div>
      </div>

      <div className="mt-3.5 flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          data-testid="search-provider-save"
          disabled={loading || saving || view === null}
          onClick={() => void save()}
          className={assistant
            ? 'a-primary min-h-10 rounded-xl px-4 text-xs font-medium transition-opacity hover:opacity-85 disabled:opacity-50'
            : 'min-h-11 rounded-xl bg-[#111113] px-3.5 text-sm font-semibold text-white transition-colors hover:bg-black disabled:opacity-50 sm:min-h-9'}
        >
          {saving ? '保存中…' : '保存配置'}
        </button>
        <button
          type="button"
          data-testid="search-provider-test"
          disabled={loading || testing || saving || view === null}
          onClick={() => void test()}
          className={assistant
            ? 'a-border a-text a-hover min-h-10 rounded-xl border px-4 text-xs font-medium transition-colors disabled:opacity-50'
            : 'min-h-11 rounded-xl border border-zinc-300 px-3.5 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-50 sm:min-h-9'}
        >
          {testing ? '测试中…' : '测试连接'}
        </button>
        {!loading && view === null ? (
          <button
            type="button"
            data-testid="search-provider-reload"
            onClick={() => void load()}
            className={assistant
              ? 'a-warn min-h-10 rounded-xl px-4 text-xs font-medium'
              : 'min-h-11 rounded-xl border border-amber-300 px-3.5 text-sm font-medium text-amber-800 transition-colors hover:bg-amber-50 sm:min-h-9'}
          >
            重新加载
          </button>
        ) : null}
        <span className={`basis-full text-[11px] sm:basis-auto ${assistant ? 'a-text-3' : 'text-[10px] text-zinc-400'}`}>
          {view === null && !loading ? '配置未加载：请先重新加载再测试' : '测试会发一次真实搜索请求'}
        </span>
      </div>

      {notice === null ? null : (
        <div
          data-testid="search-provider-notice"
          data-kind={notice.kind}
          role={notice.kind === 'error' ? 'alert' : 'status'}
          className={`mt-2.5 min-w-0 [overflow-wrap:anywhere] rounded-xl border px-3 py-2 text-xs ${
            assistant
              ? notice.kind === 'ok'
                ? 'a-ok-banner'
                : notice.kind === 'error'
                  ? 'a-err-banner'
                  : 'a-warn'
              : notice.kind === 'ok'
                ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                : notice.kind === 'error'
                  ? 'border-rose-300 bg-rose-50 text-rose-900'
                  : 'border-sky-300 bg-sky-50 text-sky-900'
          }`}
        >
          <span className="block min-w-0 [overflow-wrap:anywhere]">{notice.text}</span>
          {notice.code === undefined ? null : (
            <TechnicalCodeDetails
              testId="search-provider-notice-technical"
              code={notice.code}
              message={notice.message ?? null}
              className="mt-0.5"
            />
          )}
        </div>
      )}
    </section>
  )
}
