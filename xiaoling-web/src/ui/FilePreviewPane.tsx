import {
  sessionFileUrl,
  splitBoldSegments,
  type SessionFileDocBlock,
  type SessionFilePreview,
  type SessionFileSheetPreview,
  type SessionFileView,
} from '@personal/session-files/contract'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useSessionFilesStore, type SessionFileUiError } from '../store/session-files-store.ts'
import { buildSandboxDocument, SANDBOX_CSP } from './HtmlSandboxPreview.tsx'
import { FileFormatBadge, fileMetaText, icon, versionLabel } from './SessionFileCard.tsx'

export function FilePreviewPane(props: { mobile: boolean; overlay?: boolean }) {
  const pane = useSessionFilesStore((state) => state.pane)
  const closePane = useSessionFilesStore((state) => state.closePane)
  if (pane === null) return null
  const shell = props.overlay === true
    ? 'h-full w-full'
    : props.mobile
      ? 'absolute inset-0 z-30'
      : 'w-[min(560px,46vw)] shrink-0 border-l a-border'
  return (
    <aside
      data-testid="file-preview-pane"
      data-mode={pane.mode}
      aria-label={pane.mode === 'list' ? '本对话的文件' : '文件预览'}
      className={`a-surface flex min-h-0 min-w-0 flex-col ${shell}`}
    >
      {pane.mode === 'list'
        ? <FileListView mobile={props.mobile} onClose={closePane} />
        : <FilePreviewView mobile={props.mobile} onClose={closePane} />}
    </aside>
  )
}

function PaneHeader(props: { mobile: boolean; onClose: () => void; children: ReactNode }) {
  return (
    <div className="flex h-14 shrink-0 items-center gap-2 border-b a-border pl-2 pr-2 sm:pl-4">
      {props.mobile ? (
        <button type="button" data-testid="file-preview-back" aria-label="关闭文件面板" onClick={props.onClose} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl a-text-2 a-hover">
          {icon('back', 'h-5 w-5')}
        </button>
      ) : null}
      {props.children}
      {props.mobile ? null : (
        <button type="button" data-testid="file-preview-close" aria-label="关闭" title="关闭" onClick={props.onClose} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl a-text-2 a-hover">
          {icon('close', 'h-4 w-4')}
        </button>
      )}
    </div>
  )
}

function ErrorBlock(props: { error: SessionFileUiError; onRetry?: () => void }) {
  return (
    <div data-testid="file-preview-error" role="alert" className="rounded-2xl border px-4 py-3 text-sm" style={{ background: 'var(--a-err-bg)', borderColor: 'var(--a-err-border)', color: 'var(--a-err-text)' }}>
      <p>{props.error.message}</p>
      {props.onRetry === undefined ? null : (
        <button type="button" onClick={props.onRetry} className="mt-2 inline-flex h-8 items-center rounded-lg border px-3 text-xs" style={{ borderColor: 'var(--a-err-border)' }}>再试一次</button>
      )}
      <details className="mt-2 text-xs">
        <summary className="w-fit cursor-pointer select-none underline decoration-dotted underline-offset-2">技术细节</summary>
        <code className="mt-1 block break-all text-[11px]">{props.error.detail}</code>
      </details>
    </div>
  )
}

function CenterNote(props: { title: string; body: string; testId: string; action?: ReactNode }) {
  return (
    <div data-testid={props.testId} className="flex h-full flex-col items-center justify-center gap-2.5 px-6 py-10 text-center">
      <span className="inline-flex h-14 w-14 items-center justify-center rounded-2xl a-surface-2 a-text-3">{icon('files', 'h-6 w-6')}</span>
      <p className="text-sm font-medium a-text">{props.title}</p>
      <p className="max-w-[300px] text-[13px] a-text-2">{props.body}</p>
      {props.action}
    </div>
  )
}

function FileListView(props: { mobile: boolean; onClose: () => void }) {
  const items = useSessionFilesStore((state) => state.items)
  const loaded = useSessionFilesStore((state) => state.loaded)
  const loading = useSessionFilesStore((state) => state.loading)
  const error = useSessionFilesStore((state) => state.error)
  const available = useSessionFilesStore((state) => state.available)
  const sessionId = useSessionFilesStore((state) => state.sessionId)
  const openPreview = useSessionFilesStore((state) => state.openPreview)
  const loadList = useSessionFilesStore((state) => state.loadList)
  let body: ReactNode
  if (error !== null) {
    body = <div className="p-4"><ErrorBlock error={error} onRetry={() => void loadList(sessionId)} /></div>
  } else if (!loaded && loading) {
    body = <SkeletonLines testId="file-list-loading" />
  } else if (!available) {
    body = <CenterNote testId="file-list-unavailable" title="生成文件功能暂时不可用" body="可以稍后再打开看看。" />
  } else if (items.length === 0) {
    body = <CenterNote testId="file-list-empty" title="这个对话还没有文件" body="跟晓灵说「整理成 Excel」「写成 Word 发我」，生成的文件会出现在这里。" />
  } else {
    body = (
      <div className="px-2 py-3">
        <p className="mb-1.5 ml-2 text-xs a-text-3">共 {items.length} 个，最新的在上面</p>
        {items.map((file) => (
          <div key={file.id} data-testid="file-list-item" data-file-id={file.id} data-locate-id={file.id} className="flex items-center gap-1 rounded-xl a-hover">
            <button
              type="button"
              disabled={!file.available}
              onClick={() => void openPreview(file.id)}
              className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-2.5 text-left disabled:cursor-default"
            >
              <FileFormatBadge format={file.format} size="sm" dim={!file.available} />
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium a-text">
                  <span className="truncate">{file.name}</span>
                  {versionLabel(file) === null ? null : <span className="shrink-0 rounded-md border a-border px-1.5 text-[11px] font-normal a-text-3">{versionLabel(file)}</span>}
                </span>
                <span className="block text-xs a-text-3">{file.available ? fileMetaText(file) : '文件已不在了'}</span>
              </span>
            </button>
            {file.available ? (
              <a href={sessionFileUrl(file.id, { download: true })} download={file.name} aria-label={`下载 ${file.name}`} title="下载" className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl a-text-2 a-hover">
                {icon('download')}
              </a>
            ) : null}
          </div>
        ))}
      </div>
    )
  }
  return (
    <>
      <PaneHeader mobile={props.mobile} onClose={props.onClose}>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold a-text">本对话的文件</span>
      </PaneHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">{body}</div>
    </>
  )
}

function SkeletonLines(props: { testId: string }) {
  return (
    <div data-testid={props.testId} className="flex flex-col gap-2.5 p-4">
      {Array.from({ length: 8 }, (_, index) => <div key={index} className="h-6 animate-pulse rounded-md a-surface-2" />)}
      <p className="mt-2 text-xs a-text-3">正在打开…</p>
    </div>
  )
}

function FilePreviewView(props: { mobile: boolean; onClose: () => void }) {
  const preview = useSessionFilesStore((state) => state.preview)
  const openPreview = useSessionFilesStore((state) => state.openPreview)
  const openList = useSessionFilesStore((state) => state.openList)
  const listItem = useSessionFilesStore((state) => state.items.find((item) => item.id === preview?.fileId))
  const file: SessionFileView | undefined = preview?.data?.file ?? listItem
  const versions = preview?.data?.versions ?? []
  let body: ReactNode = null
  let foot = '预览只是看看，排版以下载后打开为准'
  if (preview === null || preview.loading) {
    body = <SkeletonLines testId="file-preview-loading" />
  } else if (preview.error !== null) {
    body = <div className="p-4"><ErrorBlock error={preview.error} onRetry={() => void openPreview(preview.fileId)} /></div>
  } else if (preview.data !== null) {
    if (preview.data.preview.kind === 'doc' && preview.data.preview.paper) foot = 'Word 预览是简化排版，字体和分页以下载后用 Word / WPS 打开为准'
    if (preview.data.preview.kind === 'html') foot = '网页在隔离区里运行：可以点，但不能联网、拿不到你的登录信息'
    body = <PreviewBody preview={preview.data.preview} file={preview.data.file} />
  }
  const canDownload = file !== undefined && file.available
  return (
    <>
      <PaneHeader mobile={props.mobile} onClose={props.onClose}>
        {file === undefined ? null : <FileFormatBadge format={file.format} size="sm" />}
        <span data-testid="file-preview-name" className="min-w-0 flex-1 truncate text-sm font-semibold a-text">{file?.name ?? '文件预览'}</span>
        {versions.length > 1 && file !== undefined ? (
          <select
            data-testid="file-preview-version"
            aria-label="切换版本"
            value={file.id}
            onChange={(event) => void openPreview(event.target.value)}
            className="h-8 max-w-[150px] shrink-0 rounded-lg border a-border a-surface px-1.5 text-xs a-text-2"
          >
            {versions.map((version) => (
              <option key={version.id} value={version.id}>
                {version.version === version.latestVersion ? `第 ${version.version} 版（最新）` : `第 ${version.version} 版`}
              </option>
            ))}
          </select>
        ) : null}
        {canDownload ? (
          <a
            data-testid="file-preview-download"
            href={sessionFileUrl(file.id, { download: true })}
            download={file.name}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border a-border px-3 text-xs font-medium a-text a-hover"
          >
            {icon('download')}下载
          </a>
        ) : null}
      </PaneHeader>
      <div data-testid="file-preview-body" className="min-h-0 flex-1 overflow-auto p-4">{body}</div>
      <div className="flex shrink-0 items-center gap-2 border-t a-border px-4 py-2 text-xs a-text-3">
        <span className="min-w-0 flex-1">{foot}</span>
        <button type="button" data-testid="file-preview-open-list" onClick={openList} className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 a-text-2 a-hover">
          {icon('files', 'h-3.5 w-3.5')}本对话的文件
        </button>
      </div>
    </>
  )
}

function PreviewBody(props: { preview: SessionFilePreview; file: SessionFileView }) {
  const { preview, file } = props
  const download = (
    <a href={sessionFileUrl(file.id, { download: true })} download={file.name} className="a-primary mt-1 inline-flex h-9 items-center gap-1.5 rounded-xl px-4 text-xs font-medium">
      {icon('download')}下载文件
    </a>
  )
  if (preview.kind === 'none') {
    if (preview.reason === 'missing') {
      return <CenterNote testId="file-preview-missing" title="文件已不在了" body="可能已被清理或来自未包含文件的旧备份，可以让晓灵重新生成一份。" />
    }
    if (preview.reason === 'too_large') {
      return <CenterNote testId="file-preview-too-large" title="文件太大，网页里不预览" body="下载后在电脑上打开查看。" action={download} />
    }
    return <CenterNote testId="file-preview-unsupported" title="这种格式不能在网页里预览" body="可以下载后在电脑上打开查看。" action={download} />
  }
  if (preview.kind === 'sheet') return <SheetPreview sheets={preview.sheets} />
  if (preview.kind === 'doc') return <DocPreview blocks={preview.blocks} paper={preview.paper} />
  return <HtmlFrame html={preview.html} name={file.name} />
}

function SheetPreview(props: { sheets: SessionFileSheetPreview[] }) {
  const [active, setActive] = useState(0)
  const sheet = props.sheets[Math.min(active, props.sheets.length - 1)]
  if (sheet === undefined) return null
  return (
    <div data-testid="file-preview-sheet">
      {props.sheets.length > 1 ? (
        <div role="tablist" className="mb-2.5 flex flex-wrap gap-1">
          {props.sheets.map((entry, index) => (
            <button
              key={entry.name}
              type="button"
              role="tab"
              aria-selected={index === active}
              data-testid="file-preview-sheet-tab"
              onClick={() => setActive(index)}
              className={`rounded-lg px-2.5 py-1 text-xs ${index === active ? 'a-surface-2 font-medium a-text' : 'a-text-2 a-hover'}`}
            >
              {entry.name}
            </button>
          ))}
        </div>
      ) : null}
      {sheet.truncated ? (
        <p data-testid="file-preview-truncated" className="a-warn mb-3 rounded-xl px-3.5 py-2.5 text-[13px]">
          这个表有 {sheet.totalRows.toLocaleString('zh-CN')} 行，网页里只显示前 {sheet.rows.length} 行。完整内容请下载后用 Excel / WPS 打开。
        </p>
      ) : null}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[12.5px] tabular-nums">
          <thead>
            <tr>
              {sheet.columns.map((column, index) => (
                <th key={index} className="whitespace-nowrap border a-border a-surface-2 px-2 py-1.5 text-left font-medium a-text-2">{column}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sheet.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {sheet.columns.map((_, index) => {
                  const cell = row[index] ?? null
                  return (
                    <td key={index} className={`whitespace-nowrap border a-border px-2 py-1.5 a-text ${typeof cell === 'number' ? 'text-right' : ''}`}>
                      {cell === null ? '' : typeof cell === 'boolean' ? (cell ? '是' : '否') : String(cell)}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {sheet.rows.length === 0 ? <p className="mt-3 text-xs a-text-3">这个工作表只有表头，没有数据行。</p> : null}
    </div>
  )
}

function Inline(props: { text: string }) {
  return (
    <>
      {splitBoldSegments(props.text).map((segment, index) => (segment.bold ? <strong key={index}>{segment.text}</strong> : <span key={index}>{segment.text}</span>))}
    </>
  )
}

function DocPreview(props: { blocks: SessionFileDocBlock[]; paper: boolean }) {
  // 纸面（Word）固定白底深字；Markdown 跟随主题。
  const line = props.paper ? 'border-black/15' : 'a-border'
  const shade = props.paper ? 'bg-black/5' : 'a-surface-2'
  const content = props.blocks.map((block, index) => {
    if (block.type === 'heading') {
      const size = block.level === 1 ? 'text-xl mt-1 mb-3' : block.level === 2 ? 'text-[15.5px] mt-5 mb-1.5' : 'text-sm mt-4 mb-1'
      return <p key={index} role="heading" aria-level={block.level} className={`font-semibold ${size}`}><Inline text={block.text} /></p>
    }
    if (block.type === 'paragraph') return <p key={index} className="my-2"><Inline text={block.text} /></p>
    if (block.type === 'list') {
      const items = block.items.map((item, itemIndex) => <li key={itemIndex}><Inline text={item} /></li>)
      return block.ordered
        ? <ol key={index} className="my-1.5 list-decimal pl-5">{items}</ol>
        : <ul key={index} className="my-1.5 list-disc pl-5">{items}</ul>
    }
    if (block.type === 'code') {
      return <pre key={index} className={`my-2 overflow-x-auto whitespace-pre rounded-lg ${shade} p-3 font-mono text-xs`}>{block.text}</pre>
    }
    return (
      <div key={index} className="my-3 overflow-x-auto">
        <table className="w-full border-collapse text-[13px]">
          <thead><tr>{block.header.map((cell, cellIndex) => <th key={cellIndex} className={`border ${line} ${shade} px-2 py-1 text-left font-medium`}>{cell}</th>)}</tr></thead>
          <tbody>
            {block.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>{block.header.map((_, cellIndex) => <td key={cellIndex} className={`border ${line} px-2 py-1`}>{row[cellIndex] ?? ''}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  })
  if (props.paper) {
    return (
      <div data-testid="file-preview-doc" data-paper="true" className="mx-auto max-w-[640px] rounded bg-white px-6 py-8 text-sm leading-7 text-stone-900 shadow-[0_1px_6px_rgba(0,0,0,0.12)] sm:px-10">
        {content}
      </div>
    )
  }
  return <div data-testid="file-preview-doc" data-paper="false" className="mx-auto max-w-[640px] text-sm leading-7 a-text">{content}</div>
}

function HtmlFrame(props: { html: string; name: string }) {
  // 兜底：不管源码里有没有被注释包住的 <head>，文档最前面都先放一条「不能联网」规则（多条 CSP 取交集，只加严）。
  const doc = useMemo(() => `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}">${buildSandboxDocument(props.html)}`, [props.html])
  return (
    <div data-testid="file-preview-html" className="flex h-full min-h-[360px] flex-col overflow-hidden rounded-xl border border-dashed a-border-strong">
      <p className="a-surface-2 shrink-0 px-3 py-1.5 text-[11.5px] a-text-3">在隔离区打开：不能联网、拿不到你的登录信息</p>
      <iframe
        data-testid="file-preview-html-frame"
        title={`${props.name} 预览`}
        srcDoc={doc}
        // 永不加 allow-same-origin：opaque origin，脚本拿不到 cookie / 本站页面。
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        className="min-h-0 w-full flex-1 bg-white"
      />
    </div>
  )
}

export function WorkbenchFilePreview(props: { sessionId: string | null }) {
  const pane = useSessionFilesStore((state) => state.pane)
  const closePane = useSessionFilesStore((state) => state.closePane)
  useEffect(() => {
    void useSessionFilesStore.getState().loadList(props.sessionId)
  }, [props.sessionId])
  useEffect(() => {
    if (pane === null) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closePane()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pane, closePane])
  if (pane === null) return null
  return (
    <div data-assistant-theme="light" data-testid="workbench-file-preview" className="fixed inset-0 z-50 flex justify-end">
      <button type="button" aria-label="关闭预览" tabIndex={-1} onClick={closePane} className="absolute inset-0 cursor-default bg-black/20" />
      <div className="a-text relative flex h-full w-full flex-col shadow-2xl sm:w-[min(560px,92vw)]">
        <FilePreviewPane mobile={false} overlay />
      </div>
    </div>
  )
}
