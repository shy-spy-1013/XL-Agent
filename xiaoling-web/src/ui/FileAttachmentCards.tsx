import {
  documentKindLabel,
  formatFileBytes,
  formatFileReadySummary,
  type FileAttachmentSummary,
  type ModelVisionMode,
} from '@personal/document-reader/contract'
import type { PendingFileAttachment } from './FileAttachmentUpload.ts'


function FileIconSvg(props: { kindLabel: string; className?: string }) {
  const cls = props.className ?? 'h-4 w-4'
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cls}
      aria-hidden="true"
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
      {props.kindLabel === 'ZIP' ? (
        <path d="M10 12h4M10 15h4M10 18h2" />
      ) : props.kindLabel === 'Excel' ? (
        <path d="M8 13h8M8 17h8M12 13v4" />
      ) : (
        <path d="M8 13h8M8 17h5" />
      )}
    </svg>
  )
}

export interface ComposerFileCardsProps {
  items: readonly PendingFileAttachment[]
  variant: 'assistant' | 'workbench'
  visionSupported?: boolean
  visionMode?: ModelVisionMode
  onRemove: (localId: string) => void
}

export function ComposerFileCards(props: ComposerFileCardsProps) {
  if (props.items.length === 0) return null
  const assistant = props.variant === 'assistant'
  const effectiveVisionMode: ModelVisionMode = props.visionMode
    ?? (props.visionSupported === false ? 'unavailable' : 'direct')
  const visionSupported = effectiveVisionMode === 'direct' || effectiveVisionMode === 'try-direct'
  return (
    <div
      data-testid="composer-file-cards"
      className="mb-2 flex max-w-full flex-wrap items-start gap-2"
    >
      {props.items.map((item) => {
        const isError = item.status === 'error'
        const isBusy = item.status === 'uploading' || item.status === 'reading'
        const isNotice = item.status === 'ready' && (
          (item.noticeKind !== null && item.noticeKind !== undefined)
          || (!visionSupported && ((item.scannedPageCount ?? 0) > 0 || (item.embeddedImageCount ?? 0) > 0))
        )
        const statusText = item.status === 'uploading'
          ? '上传中…'
          : item.status === 'reading'
            ? '读取中…'
            : item.status === 'error'
              ? (item.errorMessage ?? '文件读取失败')
              : item.kind !== undefined && item.unitCount !== undefined && item.unitLabel !== undefined
                ? formatFileReadySummary(
                    {
                      kind: item.kind,
                      unitCount: item.unitCount,
                      unitLabel: item.unitLabel,
                      ...(item.readableCount === undefined ? {} : { readableCount: item.readableCount }),
                      noticeKind: item.noticeKind ?? null,
                      ...(item.scannedPageCount === undefined ? {} : { scannedPageCount: item.scannedPageCount }),
                      ...(item.embeddedImageCount === undefined ? {} : { embeddedImageCount: item.embeddedImageCount }),
                    },
                    { visionMode: effectiveVisionMode },
                  )
                : (item.summaryText ?? '可发送')

        const cardClass = isError
          ? assistant
            ? 'a-err-banner border border-rose-500/40'
            : 'border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/70 dark:text-rose-100'
          : isNotice
            ? assistant
              ? 'a-warn border'
              : 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-100'
            : assistant
              ? 'a-surface-2 a-border a-text-2'
              : 'border-zinc-200 bg-zinc-50 text-zinc-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100'

        return (
          <div
            key={item.localId}
            data-testid="file-attachment-card"
            data-status={item.status}
            data-notice-kind={item.noticeKind ?? ''}
            data-scanned-pages={item.scannedPageCount ?? 0}
            data-embedded-images={item.embeddedImageCount ?? 0}
            data-file-name={item.name}
            className={`flex min-w-0 max-w-full items-start gap-2 rounded-xl border px-2.5 py-2 text-xs sm:max-w-[19rem] ${cardClass}`}
          >
            <span className="mt-0.5 inline-flex shrink-0 items-center opacity-75">
              <FileIconSvg kindLabel={item.kindLabel} className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-baseline gap-1.5">
                <span className="min-w-0 truncate font-medium" title={item.name}>
                  {item.name}
                </span>
                <span className="shrink-0 text-[10px] opacity-65">
                  {item.kindLabel} · {formatFileBytes(item.bytes)}
                </span>
              </div>
              <p
                data-testid="file-attachment-status"
                className={`mt-0.5 min-w-0 [overflow-wrap:anywhere] text-[11px] leading-snug ${
                  isError
                    ? 'font-medium'
                    : isBusy
                      ? 'flex items-center gap-1 opacity-80'
                      : 'opacity-80'
                }`}
              >
                {isBusy ? (
                  <span
                    aria-hidden="true"
                    className="inline-block h-2.5 w-2.5 shrink-0 animate-spin rounded-full border border-current border-t-transparent"
                  />
                ) : null}
                <span>{statusText}</span>
              </p>
              {isError && item.technicalDetail !== undefined && item.technicalDetail.length > 0 ? (
                <details
                  data-testid="file-attachment-technical-details"
                  className="mt-1 min-w-0 text-[10px] opacity-80"
                >
                  <summary className="w-fit cursor-pointer select-none underline decoration-dotted underline-offset-2">
                    技术细节
                  </summary>
                  <code className="mt-0.5 block break-all font-mono text-[10px]">
                    {item.technicalDetail}
                  </code>
                </details>
              ) : null}
            </div>
            <button
              type="button"
              data-testid="file-attachment-remove"
              aria-label={`移除文件 ${item.name}`}
              title={`移除 ${item.name}`}
              onClick={() => props.onRemove(item.localId)}
              className="inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded-lg px-1.5 text-sm leading-none opacity-65 transition hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10"
            >
              ×
            </button>
          </div>
        )
      })}
    </div>
  )
}

export interface BubbleFileCardsProps {
  items: readonly FileAttachmentSummary[]
  variant: 'assistant' | 'workbench'
  visionSupported?: boolean
  visionMode?: ModelVisionMode
}

export function BubbleFileCards(props: BubbleFileCardsProps) {
  if (props.items.length === 0) return null
  const assistant = props.variant === 'assistant'
  return (
    <div
      data-testid="bubble-file-cards"
      className="mb-2 flex max-w-full flex-wrap gap-1.5"
    >
      {props.items.map((item) => {
        const kindLabel = documentKindLabel(item.kind)
        const summary = formatFileReadySummary(
          item,
          props.visionMode !== undefined
            ? { visionMode: props.visionMode }
            : props.visionSupported === undefined
              ? undefined
              : { visionSupported: props.visionSupported },
        ).replace(/^可发送 · /u, '')
        return (
          <div
            key={item.attachmentId}
            data-testid="bubble-file-card"
            data-attachment-id={item.attachmentId}
            data-file-kind={item.kind}
            className={`flex min-w-0 max-w-full items-center gap-2 rounded-xl border px-2.5 py-1.5 text-xs ${
              assistant
                ? 'a-surface a-border a-text'
                : 'border-zinc-200 bg-white/85 text-zinc-800 dark:border-zinc-700 dark:bg-zinc-900/90 dark:text-zinc-100'
            }`}
          >
            <span className="shrink-0 opacity-75">
              <FileIconSvg kindLabel={kindLabel} className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium" title={item.name}>
                {item.name}
              </div>
              <div className="truncate text-[10px] opacity-70">
                {kindLabel} · {formatFileBytes(item.bytes)} · {summary}
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}
