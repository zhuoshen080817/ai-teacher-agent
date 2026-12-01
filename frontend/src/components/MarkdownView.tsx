import { useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import type { Components } from 'react-markdown'

interface MarkdownViewProps {
  content: string
  /** dark 用于深色板书，light 用于笔记与聊天 */
  variant?: 'light' | 'dark'
  /** compact 用于侧边栏聊天气泡，间距更紧凑 */
  compact?: boolean
}

function CodeBlock({
  code,
  language,
  dark,
}: {
  code: string
  language: string
  dark: boolean
}) {
  const [copied, setCopied] = useState(false)

  async function handleCopy() {
    let ok = false
    try {
      await navigator.clipboard.writeText(code)
      ok = true
    } catch {
      const textarea = document.createElement('textarea')
      textarea.value = code
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      textarea.select()
      try {
        ok = document.execCommand('copy')
      } catch {
        ok = false
      } finally {
        document.body.removeChild(textarea)
      }
    }
    if (ok) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    }
  }

  return (
    <div
      className={`my-2.5 overflow-hidden rounded-xl border ${
        dark
          ? 'border-white/12 bg-black/55'
          : 'border-slate-700/80 bg-[#12151b]'
      }`}
    >
      <div className="flex items-center justify-between border-b border-white/10 bg-white/[0.03] px-3 py-1.5 text-[11px] text-slate-400">
        <span className="font-mono uppercase tracking-wider text-slate-400">
          {language || 'code'}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
            copied
              ? 'bg-emerald-500/20 text-emerald-300'
              : 'text-slate-300 hover:bg-white/10 hover:text-white'
          }`}
        >
          {copied ? '已复制 ✓' : '复制代码'}
        </button>
      </div>
      <pre className="dark-scroll overflow-x-auto p-3 text-xs leading-6 text-slate-100">
        <code className="font-mono code-no-ligatures">{code}</code>
      </pre>
    </div>
  )
}

export default function MarkdownView({
  content,
  variant = 'light',
  compact = false,
}: MarkdownViewProps) {
  const dark = variant === 'dark'

  const bodyText = dark ? 'text-slate-100' : 'text-slate-700'
  const strongText = dark
    ? 'font-semibold text-white'
    : compact
      ? 'font-semibold text-slate-900'
      : 'rounded bg-amber-100/65 px-1 py-0.5 font-semibold text-slate-900'
  const headingText = dark ? 'text-white' : 'text-slate-900'
  const codeInline = dark
    ? 'border border-white/10 bg-white/10 text-amber-100'
    : 'border border-slate-200/90 bg-slate-100 text-slate-800'
  const quoteStyle = dark
    ? 'border-[#f3c969]/45 bg-white/5 text-slate-300'
    : 'border-amber-400/70 bg-amber-50/50 text-slate-600'
  const hrColor = dark ? 'border-white/10' : 'border-slate-200'
  const tableBorder = dark ? 'border-white/15' : 'border-slate-200'
  const tableHeadBg = dark ? 'bg-white/10' : 'bg-slate-100'
  const pSpacing = compact ? 'my-1.5 text-sm leading-6' : 'my-2.5 text-[14.5px] leading-7'
  const liSpacing = compact ? 'text-sm leading-6' : 'text-[14.5px] leading-7'

  const components: Components = {
    h1: ({ children }) => (
      <h3
        className={`mt-5 mb-2.5 flex items-center gap-2 text-lg font-semibold first:mt-0 ${headingText}`}
      >
        {!dark && !compact && (
          <span className="h-4 w-1 shrink-0 rounded-full bg-slate-900" aria-hidden="true" />
        )}
        <span>{children}</span>
      </h3>
    ),
    h2: ({ children }) => (
      <h4
        className={`mt-4 mb-2 flex items-center gap-2 text-base font-semibold first:mt-0 ${headingText}`}
      >
        {!dark && !compact && (
          <span className="h-3.5 w-1 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
        )}
        <span>{children}</span>
      </h4>
    ),
    h3: ({ children }) => (
      <h5 className={`mt-3.5 mb-1.5 text-sm font-semibold first:mt-0 ${headingText}`}>
        {children}
      </h5>
    ),
    h4: ({ children }) => (
      <h6 className={`mt-3 mb-1 text-sm font-semibold first:mt-0 ${headingText}`}>
        {children}
      </h6>
    ),
    p: ({ children }) => <p className={`${pSpacing} ${bodyText}`}>{children}</p>,
    ul: ({ children }) => (
      <ul className={`my-2 list-disc space-y-1 pl-5 ${bodyText}`}>{children}</ul>
    ),
    ol: ({ children }) => (
      <ol className={`my-2 list-decimal space-y-1 pl-5 ${bodyText}`}>
        {children}
      </ol>
    ),
    li: ({ children }) => <li className={`${liSpacing} ${bodyText}`}>{children}</li>,
    strong: ({ children }) => <strong className={strongText}>{children}</strong>,
    a: ({ children, href }) => (
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className="text-slate-600 underline decoration-slate-400/70 underline-offset-2 hover:text-slate-900"
      >
        {children}
      </a>
    ),
    blockquote: ({ children }) => (
      <blockquote
        className={`my-2.5 rounded-r-xl border-l-4 px-3.5 py-2 text-sm leading-7 ${quoteStyle}`}
      >
        {children}
      </blockquote>
    ),
    hr: () => <hr className={`my-4 border-t ${hrColor}`} />,
    table: ({ children }) => (
      <div className="my-3 overflow-x-auto rounded-lg border border-slate-200/70">
        <table className={`w-full border-collapse text-sm ${bodyText}`}>
          {children}
        </table>
      </div>
    ),
    thead: ({ children }) => <thead className={tableHeadBg}>{children}</thead>,
    th: ({ children }) => (
      <th
        className={`border px-3 py-2 text-left font-semibold ${tableBorder} ${
          dark ? 'text-white' : 'text-slate-900'
        }`}
      >
        {children}
      </th>
    ),
    td: ({ children }) => (
      <td className={`border px-3 py-2 align-top leading-6 ${tableBorder}`}>
        {children}
      </td>
    ),
    pre: ({ children }) => <>{children}</>,
    code: ({ className, children }) => {
      const langMatch =
        typeof className === 'string'
          ? className.match(/language-([A-Za-z0-9_+#.-]+)/)
          : null
      const rawText = String(children).replace(/\n$/, '')
      const isBlock = Boolean(langMatch) || String(children).includes('\n')

      if (isBlock) {
        return (
          <CodeBlock
            code={rawText}
            language={langMatch?.[1] ?? 'code'}
            dark={dark}
          />
        )
      }

      return (
        <code
          className={`code-no-ligatures rounded-md px-1.5 py-0.5 font-mono text-[0.86em] ${codeInline}`}
        >
          {children}
        </code>
      )
    },
  }

  if (!content.trim()) {
    return <p className="text-sm text-slate-500">暂无内容</p>
  }

  return (
    <div className={dark ? 'text-slate-100' : 'text-slate-700'}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: false }]]}
        components={components}
      >
        {content}
      </ReactMarkdown>
    </div>
  )
}
