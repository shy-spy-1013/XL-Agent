import {
  formatSessionFileSize,
  sessionFileFormatLabel,
  sessionFileUrl,
  type SessionFileFormat,
  type SessionFileView,
} from '@personal/session-files/contract'
import type { SessionFileNoticeView } from '../store/apply-frame.ts'
import { useSessionFilesStore } from '../store/session-files-store.ts'


const FORMAT_BADGE: Record<SessionFileFormat, { text: string; color: string }> = {
  xlsx: { text: 'XLSX', color: '#15803D' },
  csv: { text: 'CSV', color: '#0F766E' },
  docx: { text: 'DOCX', color: '#1D4ED8' },
  md: { text: 'MD', color: '#57534E' },
  html: { text: 'HTML', color: '#C2410C' },
}

export function FileFormatBadge(props: { format: SessionFileFormat; size?: 'sm' | 'md'; dim?: boolean }) {
  const badge = FORMAT_BADGE[props.format]
  const size = props.size === 'sm' ? 'h-8 w-8 rounded-lg text-[9px]' : 'h-10 w-10 rounded-[10px] text-[10px]'
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center font-bold tracking-wide text-white ${size} ${props.dim === true ? 'opacity-50' : ''}`}
      style={{ background: badge.color }}
    >
      {badge.text}
    </span>
  )
}

export function versionLabel(file: SessionFileView): string | null {
  if (file.latestVersion <= 1) return null
  return file.version === file.latestVersion ? `第 ${file.version} 版（最新）` : `第 ${file.version} 版`
}

export function fileMetaText(file: SessionFileView): string {
  return `${sessionFileFormatLabel(file.format)} · ${formatSessionFileSize(file.sizeBytes)}`
}

const BUTTON = 'inline-flex h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-medium transition-colors'

export function SessionFileCards(props: { notices: SessionFileNoticeView[]; themed?: boolean }) {
  return (
    <div
      {...(props.themed === true ? { 'data-assistant-theme': 'light' } : {})}
      className={`mx-auto flex w-full flex-col gap-2 px-4 pb-2 ${props.themed === true ? 'max-w-4xl xl:max-w-5xl' : 'max-w-[720px]'}`}
    >
      {props.notices.map((notice) => <SessionFileCard key={notice.seq} notice={notice} />)}
    </div>
  )
}

function SessionFileCard(props: { notice: SessionFileNoticeView }) {
  const snapshot = props.notice.file
  const live = useSessionFilesStore((state) => state.items.find((item) => item.id === snapshot.id))
  const openPreview = useSessionFilesStore((state) => state.openPreview)
  const file = live ?? snapshot
  const ver = versionLabel(file)

  if (!file.available) {
    return (
      <div data-testid="session-file-card" data-state="missing" className="a-card flex max-w-[460px] items-center gap-3 rounded-2xl px-3.5 py-3 opacity-70">
        <FileFormatBadge format={file.format} dim />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium a-text">{file.name}</p>
          <p className="text-xs a-text-3">文件已不在了，可以让晓灵重新生成</p>
        </div>
      </div>
    )
  }

  return (
    <div data-testid="session-file-card" data-state="ready" data-file-id={file.id} className="a-card flex max-w-[460px] flex-wrap items-center gap-3 rounded-2xl px-3.5 py-3">
      <FileFormatBadge format={file.format} />
      <div className="min-w-[140px] flex-1">
        <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium a-text">
          <span data-testid="session-file-name" className="truncate">{file.name}</span>
          {ver === null ? null : (
            <span data-testid="session-file-version" className="shrink-0 rounded-md border a-border px-1.5 text-[11px] font-normal a-text-3">{ver}</span>
          )}
        </p>
        <p className="text-xs a-text-3">{fileMetaText(file)}</p>
      </div>
      <div className="flex shrink-0 gap-1">
        <button
          type="button"
          data-testid="session-file-preview"
          onClick={() => void openPreview(file.id)}
          className={`${BUTTON} border a-border a-surface a-text a-hover`}
        >
          {icon('eye')}预览
        </button>
        <a
          data-testid="session-file-download"
          href={sessionFileUrl(file.id, { download: true })}
          download={file.name}
          aria-label={`下载 ${file.name}`}
          className={`${BUTTON} a-text-2 a-hover`}
        >
          {icon('download')}<span className="max-sm:hidden">下载</span>
        </a>
      </div>
    </div>
  )
}

export function icon(name: 'eye' | 'download' | 'files' | 'close' | 'back', className = 'h-4 w-4') {
  const paths: Record<typeof name, string> = {
    eye: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
    download: 'M12 4v11 M7 10l5 5 5-5 M5 20h14',
    files: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5 M9 13h6 M9 17h4',
    close: 'M6 6l12 12 M18 6L6 18',
    back: 'M15 18l-6-6 6-6',
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
      {paths[name].split(' M').map((d, index) => <path key={index} d={index === 0 ? d : `M${d}`} />)}
    </svg>
  )
}
