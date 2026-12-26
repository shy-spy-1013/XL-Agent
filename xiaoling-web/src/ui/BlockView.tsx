import { memo, useEffect, useRef } from 'react'
import {
  isTableSeparator,
  listItemsOf,
  parseInline,
  splitMarkdownBlocks,
  tableCells,
  type InlineToken,
  type MarkdownBlock,
} from '../store/markdown.ts'
import { CopyButton } from './CopyButton.tsx'


let renders = 0

declare global {
  interface Window {
    __wp13BlockRenders?: number
    __wp13BlockRendersReset?: () => void
  }
}

function bumpRenders(): void {
  renders += 1
  if (typeof window !== 'undefined') window.__wp13BlockRenders = renders
}

if (typeof window !== 'undefined') {
  window.__wp13BlockRenders = renders
  window.__wp13BlockRendersReset = () => {
    renders = 0
    window.__wp13BlockRenders = 0
  }
}

export const BlockView = memo(function BlockView(props: {
  block: MarkdownBlock
  live?: boolean
  onDark?: boolean
  variant?: 'workbench' | 'assistant'
}) {
  // D1：流式块是易失的、每个 delta 都会重算，不参与「历史块 memo」计数；
  // 计数只反映落定块的重复渲染（perf.e2e 的既有断言口径）。
  if (props.live !== true) bumpRenders()
  const { block } = props
  const onDark = props.onDark === true
  const assistantVariant = props.variant === 'assistant'
  if (block.kind === 'code') return <CodeBlock content={block.content} lang={block.lang} live={props.live === true} onDark={onDark} />
  if (block.kind === 'table') return <TableBlock content={block.content} onDark={onDark} />
  if (block.kind === 'hr') {
    return (
      <hr
        data-block-kind="hr"
        className={`my-2 border-0 border-t ${onDark ? 'border-white/25' : 'border-zinc-200 dark:border-zinc-700/80'}`}
      />
    )
  }
  if (block.kind === 'heading') {
    const level = block.level ?? 3
    const Tag = (`h${level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6')
    const sizeClass = assistantVariant
      ? (level <= 2 ? 'mt-1.5 text-[16.5px]' : 'mt-1 text-[15.5px]')
      : (level === 1 ? 'mt-2 text-[18px]' : level === 2 ? 'mt-1.5 text-[16.5px]' : 'mt-1 text-[15.5px]')
    return (
      <Tag
        data-block-kind="heading"
        data-heading-level={level}
        className={`m-0 font-semibold leading-snug min-w-0 [overflow-wrap:anywhere] ${sizeClass}`}
      >
        <InlineText text={block.content} onDark={onDark} />
      </Tag>
    )
  }
  if (block.kind === 'blockquote') {
    const parts = block.content.split(/\n{2,}/u).filter((part) => part.length > 0)
    return (
      <blockquote
        data-block-kind="blockquote"
        className={`my-1 min-w-0 max-w-full border-l-2 pl-3 text-[14.5px] leading-relaxed ${
          onDark ? 'border-white/30 text-white/80' : 'border-zinc-300 text-zinc-600 dark:border-zinc-600 dark:text-zinc-300'
        }`}
      >
        {(parts.length === 0 ? [block.content] : parts).map((part, idx) => (
          <p key={`bq-${idx}`} className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] not-first:mt-1.5">
            <InlineText text={part} onDark={onDark} />
          </p>
        ))}
      </blockquote>
    )
  }
  if (block.kind === 'list') {
    const list = listItemsOf(block.content)
    const ListTag = block.ordered === true || list.ordered ? 'ol' : 'ul'
    return (
      <ListTag
        data-block-kind="list"
        className={`m-0 flex min-w-0 max-w-full flex-col gap-1 pl-5 text-[15px] leading-relaxed ${ListTag === 'ol' ? 'list-decimal' : 'list-disc'}`}
      >
        {list.items.map((item, index) => (
          <li key={`item-${index}`} className="min-w-0 [overflow-wrap:anywhere]">
            <InlineText text={item} onDark={onDark} />
          </li>
        ))}
      </ListTag>
    )
  }
  return (
    <p data-block-kind="paragraph" className="whitespace-pre-wrap min-w-0 [overflow-wrap:anywhere] text-[15px] leading-relaxed">
      <InlineText text={block.content} onDark={onDark} />
    </p>
  )
})

/** 行内基础格式：安全渲染为 React 节点（不注入 HTML；链接只允许 http(s)）。 */
export function InlineText(props: { text: string; onDark?: boolean }) {
  const tokens = parseInline(props.text)
  return (
    <>
      {tokens.map((token, index) => (
        <InlineTokenView key={`inline-${index}`} token={token} onDark={props.onDark === true} />
      ))}
    </>
  )
}

function InlineTokenView(props: { token: InlineToken; onDark: boolean }) {
  const token = props.token
  if (token.kind === 'code') {
    return (
      <code
        className={
          props.onDark
            ? '[overflow-wrap:anywhere] rounded bg-white/15 px-1 py-0.5 font-mono text-[13px] text-white'
            : '[overflow-wrap:anywhere] rounded bg-slate-100 px-1 py-0.5 font-mono text-[13px] dark:bg-white/10 dark:text-zinc-100'
        }
      >
        {token.text}
      </code>
    )
  }
  if (token.kind === 'strong') {
    return <strong className="font-semibold">{token.text}</strong>
  }
  if (token.kind === 'em') {
    return <em className="italic">{token.text}</em>
  }
  if (token.kind === 'link') {
    return (
      <a
        data-inline-link=""
        href={token.href}
        target="_blank"
        rel="noopener noreferrer"
        className={
          props.onDark
            ? '[overflow-wrap:anywhere] text-sky-200 underline underline-offset-2 hover:text-sky-100'
            : '[overflow-wrap:anywhere] text-sky-700 underline underline-offset-2 hover:text-sky-600 dark:text-sky-400 dark:hover:text-sky-300'
        }
      >
        {token.text}
      </a>
    )
  }
  return <>{token.text}</>
}

const CodeBlock = memo(function CodeBlock(props: { content: string; lang?: string; live: boolean; onDark?: boolean }) {
  const ref = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const element = ref.current
    if (element === null) return
    // 流式期间不做高亮（每个 delta 重复 import / 高亮没有收益）；落定后再做一次。
    if (props.live) return
    let cancelled = false
    // 动态加载：首屏 / 流式阶段零成本；失败静默（代码照样可读）。
    void import('highlight.js/lib/common')
      .then((module) => {
        if (cancelled || ref.current === null) return
        module.default.highlightElement(ref.current)
      })
      .catch(() => {
        // 高亮是增强，不是正确性：加载失败不回退正文。
      })
    return () => {
      cancelled = true
    }
  }, [props.content, props.lang, props.live])

  return (
    <div
      data-block-kind="code"
      className={`my-2 min-w-0 max-w-full overflow-hidden rounded-xl border shadow-sm ${
        props.onDark === true ? 'border-white/20' : 'border-zinc-200/90 dark:border-white/10'
      }`}
    >
      <div
        className={`flex items-center justify-between border-b px-3 py-1.5 text-[11px] ${
          props.onDark === true
            ? 'border-white/15 bg-white/10 text-white/70'
            : 'border-zinc-200/70 bg-zinc-100/70 text-zinc-500 dark:border-white/10 dark:bg-white/5 dark:text-zinc-400'
        }`}
      >
        <span
          data-testid="code-lang"
          className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider ${
            props.onDark === true
              ? 'bg-white/15 text-white/80'
              : 'bg-zinc-200/80 text-zinc-600 dark:bg-white/10 dark:text-zinc-300'
          }`}
        >
          {props.lang ?? 'text'}
        </span>
        <span className="flex items-center gap-2">
          {props.live ? null : <CopyButton text={props.content} testId="copy-code" label="复制代码" copiedLabel="已复制代码" />}
        </span>
      </div>
      <pre
        className={`m-0 overflow-x-auto p-3 text-[13px] leading-relaxed font-mono ${
          props.onDark === true ? 'bg-white/10 text-white' : 'bg-[#fafafa] dark:bg-[#161618] dark:text-zinc-100'
        }`}
      >
        <code ref={ref} data-lang={props.lang ?? 'text'} className="whitespace-pre">
          {props.content}
        </code>
      </pre>
    </div>
  )
})

const TableBlock = memo(function TableBlock(props: { content: string; onDark?: boolean }) {
  const rows = props.content
    .split('\n')
    .filter((row) => row.trim().length > 0 && !isTableSeparator(row))
    .map(tableCells)
  const [header, ...body] = rows
  if (header === undefined) return null
  // 表格保留单元格的自然宽度，宽表只在自身容器内横向滚动。
  return (
    <div data-block-kind="table" className="min-w-0 max-w-full overflow-x-auto overscroll-x-contain [overflow-wrap:normal]">
      <table className="min-w-full border-collapse text-left text-[13px]">
        <thead>
          <tr>
            {header.map((cell, index) => (
              <th
                key={`h-${index}`}
                className={`border px-2 py-1 font-medium ${
                  props.onDark === true
                    ? 'border-white/20 bg-white/10'
                    : 'border-slate-200 bg-slate-50 dark:border-white/10 dark:bg-white/5 dark:text-zinc-200'
                }`}
              >
                <InlineText text={cell} onDark={props.onDark === true} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, rowIndex) => (
            <tr key={`r-${rowIndex}`}>
              {row.map((cell, cellIndex) => (
                <td
                  key={`c-${cellIndex}`}
                  className={`border px-2 py-1 ${
                    props.onDark === true ? 'border-white/20' : 'border-slate-200 dark:border-white/10'
                  }`}
                >
                  <InlineText text={cell} onDark={props.onDark === true} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
})

/** 落定文本 → 块（MessageRow 的 useMemo 调它；导出便于单测与调试）。 */
export function blocksOf(text: string): MarkdownBlock[] {
  return splitMarkdownBlocks(text)
}
