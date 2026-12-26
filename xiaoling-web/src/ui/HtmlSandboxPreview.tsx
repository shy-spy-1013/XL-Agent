import { useEffect, useMemo, useRef, useState } from 'react'


export const SANDBOX_CSP
  = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; form-action 'none'; object-src 'none'; base-uri 'none'"

/** 大文件走 blob URL（避免 srcdoc 属性膨胀 / 超长属性被截断）。 */
export const SANDBOX_BLOB_THRESHOLD_BYTES = 512 * 1024

export const SANDBOX_BRIDGE_MESSAGE_TYPE = 'personal-agent/interaction'
export const SANDBOX_READY_MESSAGE_TYPE = 'personal-agent/ready'

/**
 * 注入到沙箱文档里的桥脚本（~40 行）：
 * - 暴露 `window.__personalAgentBridge.answer(q, o)` 供产物显式调用；
 * - 自动接管带 `data-question-id` + `data-option-id` 的点击（按钮 / 选项卡片）；
 * - 只 postMessage 纯数据，不读 parent、不拼 HTML。
 */
const SANDBOX_BRIDGE_SCRIPT = `<script data-personal-agent-bridge="1">
(function () {
  function post(message) {
    try { parent.postMessage(message, '*'); } catch (error) { /* 主页面不可达时静默：交互无效但页面仍可看 */ }
  }
  function answer(questionId, optionId) {
    if (typeof questionId !== 'string' || typeof optionId !== 'string') return;
    if (questionId.length === 0 || optionId.length === 0) return;
    post({ type: '${SANDBOX_BRIDGE_MESSAGE_TYPE}', kind: 'answer', questionId: questionId, optionId: optionId });
  }
  window.__personalAgentBridge = { answer: answer };
  document.addEventListener('click', function (event) {
    var target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    var option = target.closest('[data-question-id][data-option-id]');
    if (!option) return;
    event.preventDefault();
    answer(option.getAttribute('data-question-id'), option.getAttribute('data-option-id'));
  }, true);
  function ready() {
    post({ type: '${SANDBOX_READY_MESSAGE_TYPE}', sandbox: true });
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', ready, { once: true });
  } else {
    ready();
  }
})();
</script>`

/** 文档最前注入 CSP + 桥脚本；已有 `<head>` 时插在它后面（先于产物自带的任何 head 内容）。 */
export function buildSandboxDocument(html: string): string {
  const injection = `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}">${SANDBOX_BRIDGE_SCRIPT}`
  const head = /<head\b[^>]*>/iu.exec(html)
  if (head !== null) {
    const at = head.index + head[0].length
    return `${html.slice(0, at)}${injection}${html.slice(at)}`
  }
  const root = /<html\b[^>]*>/iu.exec(html)
  if (root !== null) {
    const at = root.index + root[0].length
    return `${html.slice(0, at)}<head>${injection}</head>${html.slice(at)}`
  }
  const doctype = /^\s*<!doctype[^>]*>/iu.exec(html)
  if (doctype !== null) {
    const at = doctype[0].length
    return `${html.slice(0, at)}<head>${injection}</head>${html.slice(at)}`
  }
  return `<head>${injection}</head>${html}`
}

export interface SandboxBridgeInteraction {
  type: 'answer'
  questionId: string
  optionId: string
}

export type SandboxBridgeMessage =
  | { type: 'ready' }
  | SandboxBridgeInteraction

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 白名单：只认 ready 与 answer 两种；未知类型 / 字段类型不对一律 null（不猜、不转义拼 HTML）。 */
export function parseSandboxBridgeMessage(data: unknown): SandboxBridgeMessage | null {
  if (!isRecord(data)) return null
  if (data.type === SANDBOX_READY_MESSAGE_TYPE) return { type: 'ready' }
  if (data.type !== SANDBOX_BRIDGE_MESSAGE_TYPE) return null
  if (data.kind !== 'answer') return null
  const questionId = data.questionId
  const optionId = data.optionId
  if (typeof questionId !== 'string' || typeof optionId !== 'string') return null
  if (questionId.trim().length === 0 || optionId.trim().length === 0) return null
  return { type: 'answer', questionId: questionId.trim(), optionId: optionId.trim() }
}

/**
 * 来源校验：opaque origin 的序列化值是 `"null"`，且 `source` 必须是本 iframe 的窗口。
 * 二者缺一不可（同源页面 / 其它 iframe 的伪造消息都会被拒）。
 */
export function isTrustedSandboxEvent(
  event: Pick<MessageEvent, 'origin' | 'source'>,
  expectedSource: unknown,
): boolean {
  return event.origin === 'null' && expectedSource !== null && expectedSource !== undefined && event.source === expectedSource
}

/** `readSandboxBridgeMessage`：把「来源校验 + 白名单解析」合成一步，组件与测试共用。 */
export function readSandboxBridgeMessage(
  event: Pick<MessageEvent, 'origin' | 'source' | 'data'>,
  expectedSource: unknown,
): SandboxBridgeMessage | null {
  if (!isTrustedSandboxEvent(event, expectedSource)) return null
  return parseSandboxBridgeMessage(event.data)
}

/**
 * 相对路径资源提示（契约 §1「多文件 / 相对路径资源」）：
 * v1 只渲染单文件自包含 HTML；相对路径资源在沙箱里不会加载（CSP + 无网络），
 * 这里把它们列出来让用户知道「不是页面坏了」，而不是悄悄留白。
 */
export function detectRelativeResources(html: string): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  const record = (raw: string): void => {
    const value = raw.trim()
    if (value.length === 0 || value.startsWith('#')) return
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(value)) return // https: / data: / blob: / mailto: …
    if (value.startsWith('//')) return
    if (seen.has(value)) return
    seen.add(value)
    found.push(value)
  }
  for (const match of html.matchAll(/\b(?:src|href)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/giu)) {
    const raw = match[1] ?? ''
    const unquoted = raw.startsWith('"') || raw.startsWith("'") ? raw.slice(1, -1) : raw
    record(unquoted)
  }
  for (const match of html.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/giu)) {
    record(match[2] ?? '')
  }
  return found
}

export interface SandboxAnswerInput {
  questionId: string
  optionId: string
}

export interface SandboxAnswerResult {
  ok: boolean
  message: string
}

export interface HtmlSandboxPreviewProps {
  html: string
  title?: string
  onAnswer?: (input: SandboxAnswerInput) => Promise<SandboxAnswerResult> | SandboxAnswerResult
  report?: boolean
  blobThresholdBytes?: number
}

type SandboxStatus =
  | { state: 'idle' }
  | { state: 'ready' }
  | { state: 'ignored'; count: number }
  | { state: 'submitting'; questionId: string; optionId: string }
  | { state: 'answered'; ok: boolean; message: string }

export function HtmlSandboxPreview(props: HtmlSandboxPreviewProps) {
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const onAnswerRef = useRef(props.onAnswer)
  const [status, setStatus] = useState<SandboxStatus>({ state: 'idle' })
  const [ignored, setIgnored] = useState(0)
  const threshold = props.blobThresholdBytes ?? SANDBOX_BLOB_THRESHOLD_BYTES
  const large = props.html.length > threshold
  const documentHtml = useMemo(() => buildSandboxDocument(props.html), [props.html])
  const [blobUrl, setBlobUrl] = useState<string | null>(null)
  const relativeResources = useMemo(() => detectRelativeResources(props.html), [props.html])

  useEffect(() => {
    onAnswerRef.current = props.onAnswer
  }, [props.onAnswer])

  // 大文件走 blob URL；卸载 / 内容变化时 revoke，避免内存泄漏。
  useEffect(() => {
    if (!large) {
      setBlobUrl(null)
      return
    }
    if (typeof URL.createObjectURL !== 'function' || typeof Blob === 'undefined') return
    const url = URL.createObjectURL(new Blob([documentHtml], { type: 'text/html' }))
    setBlobUrl(url)
    return () => {
      URL.revokeObjectURL(url)
    }
  }, [large, documentHtml])

  // 内容变化 = 新文档：状态与忽略计数归零（不把上一份文档的 ready 挂到新文档上）。
  useEffect(() => {
    setStatus({ state: 'idle' })
    setIgnored(0)
  }, [documentHtml])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const listener = (event: MessageEvent): void => {
      const frame = frameRef.current
      if (frame === null) return
      const message = readSandboxBridgeMessage(event, frame.contentWindow)
      if (message === null) {
        // 非白名单 / 来源不对：只计数，不展示内容，也不当作交互。
        setIgnored((current) => current + 1)
        return
      }
      if (message.type === 'ready') {
        setStatus({ state: 'ready' })
        return
      }
      const handler = onAnswerRef.current
      if (handler === undefined) {
        setStatus({ state: 'answered', ok: false, message: '交互映射未接线：沙箱里的选择没有提交。' })
        return
      }
      setStatus({ state: 'submitting', questionId: message.questionId, optionId: message.optionId })
      void Promise.resolve()
        .then(() => handler({ questionId: message.questionId, optionId: message.optionId }))
        .then((result) => {
          setStatus({ state: 'answered', ok: result.ok, message: result.message })
        })
        .catch((error: unknown) => {
          setStatus({
            state: 'answered',
            ok: false,
            message: `交互没有送达：${error instanceof Error ? error.message : String(error)}`,
          })
        })
    }
    window.addEventListener('message', listener)
    return () => window.removeEventListener('message', listener)
  }, [])

  return (
    <div data-testid="html-sandbox-preview" data-source-kind={large ? 'blob' : 'srcdoc'} className="flex min-h-0 flex-1 flex-col gap-1">
      {!props.report && <p data-testid="html-sandbox-label" className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[10px] text-amber-950 dark:border-amber-800 dark:bg-amber-100 dark:text-amber-900">
        沙箱预览：无 cookie / 无网络 / 无同源。交互按钮只会映射成既有回答命令，不会直接改任务状态。
      </p>}
      {relativeResources.length === 0 ? null : (
        <div data-testid="html-sandbox-relative-resources" data-count={relativeResources.length} className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[10px] text-amber-950 dark:border-amber-800 dark:bg-amber-100 dark:text-amber-900">
          <p className="font-medium">检测到 {relativeResources.length} 个相对路径资源：v1 只渲染单文件自包含 HTML，它们不会加载。</p>
          <ul className="mt-0.5 list-inside list-disc break-all font-mono">
            {relativeResources.slice(0, 5).map((resource) => <li key={resource}>{resource}</li>)}
          </ul>
          {relativeResources.length > 5 ? <p>其余 {relativeResources.length - 5} 个未列出。</p> : null}
          <p className="mt-0.5">需要完整页面时请下载原文件查看，或让生成端把资源内联成单文件。</p>
        </div>
      )}
      {large && blobUrl === null ? (
        <p data-testid="html-sandbox-preparing" className="px-2 py-3 text-xs text-slate-500 dark:text-slate-400">
          大文件沙箱文档准备中…（{Math.round((props.html.length / 1024) * 10) / 10} KB）
        </p>
      ) : (
        <iframe
          ref={frameRef}
          data-testid="html-sandbox-frame"
          data-sandbox="allow-scripts"
          data-source-kind={large ? 'blob' : 'srcdoc'}
          title={props.title ?? 'HTML 交互预览（沙箱）'}
          className="min-h-[320px] flex-1 resize-y rounded border border-slate-300 bg-zinc-50 dark:border-slate-700"
          {...(large && blobUrl !== null ? { src: blobUrl } : { srcDoc: documentHtml })}
          // 永不加 allow-same-origin：opaque origin 是三重阻断的第一条。
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
        />
      )}
      {!props.report && <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-500 dark:text-slate-400">
        <span data-testid="html-sandbox-status" data-state={status.state} className={status.state === 'answered' && !status.ok ? 'text-rose-700 dark:text-rose-700' : ''}>
          {statusText(status)}
        </span>
        {ignored === 0 ? null : (
          <span data-testid="html-sandbox-ignored" data-count={ignored}>已忽略 {ignored} 条非白名单 / 来源不符的消息</span>
        )}
        <span>多条 CSP 取交集：产物自带的更严策略仍然生效。</span>
      </div>}
    </div>
  )
}

function statusText(status: SandboxStatus): string {
  switch (status.state) {
    case 'idle':
      return '沙箱文档加载中…'
    case 'ready':
      return '沙箱已就绪（opaque origin 已校验）。'
    case 'ignored':
      return '只接受白名单消息。'
    case 'submitting':
      return `正在把选择映射成回答：${status.questionId} / ${status.optionId}…`
    case 'answered':
      return status.message
  }
}
