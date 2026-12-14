import { Suspense, lazy, memo } from 'react'

export interface MarkdownViewProps {
  content: string
  /** 兼容保留，全站统一深色石墨令牌 */
  variant?: 'light' | 'dark'
  /** compact 用于侧边栏伴读对话，字号与间距更紧凑 */
  compact?: boolean
  /** inline 用于题干、选项、解析等内联文本与 LaTeX 公式混排 */
  inline?: boolean
}

const LazyMarkdownRenderer = lazy(() => import('./MarkdownRenderer'))

const RICH_MARKDOWN_CHAR_RE = /[#*`_$\\[\]|~<>]/
const RICH_MARKDOWN_URL_RE = /https?:\/\/|www\./i
const RICH_MARKDOWN_LIST_RE = /^\s*(?:[-+*]|\d+[.)])\s/
const RICH_MARKDOWN_HR_RE = /^\s*(?:[-_*]\s*){3,}$/

function hasRichMarkdownSyntax(raw: string): boolean {
  if (raw.includes('\n') || raw.includes('\r')) return true
  if (RICH_MARKDOWN_CHAR_RE.test(raw)) return true
  if (RICH_MARKDOWN_URL_RE.test(raw)) return true
  if (RICH_MARKDOWN_LIST_RE.test(raw)) return true
  if (RICH_MARKDOWN_HR_RE.test(raw)) return true
  return false
}

function MarkdownView({
  content,
  compact = false,
  inline = false,
}: MarkdownViewProps) {
  if (!content.trim()) {
    return inline ? null : <p className="text-body text-fg-3">暂无内容</p>
  }

  const bodyText = inline ? 'text-inherit' : compact ? 'text-fg-2' : 'text-fg-1'
  const pSpacing = compact ? 'my-1.5 text-body' : 'my-3 text-read'

  // 纯简单文本零加载 react-markdown 与 katex，DOM 结构与样式完全一致
  if (!hasRichMarkdownSyntax(content)) {
    if (inline) {
      return (
        <span className="inline-markdown inline">
          <span>{content}</span>
        </span>
      )
    }
    return (
      <div className={bodyText}>
        <p className={`${pSpacing} ${bodyText}`}>{content}</p>
      </div>
    )
  }

  const fallback = inline ? (
    <span className="inline-markdown inline">
      <span>{content}</span>
    </span>
  ) : (
    <div className={bodyText}>
      <p className={`${pSpacing} ${bodyText} whitespace-pre-wrap`}>{content}</p>
    </div>
  )

  return (
    <Suspense fallback={fallback}>
      <LazyMarkdownRenderer
        content={content}
        compact={compact}
        inline={inline}
      />
    </Suspense>
  )
}

export default memo(MarkdownView)
