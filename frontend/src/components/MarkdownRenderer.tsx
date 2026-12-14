import { memo, useMemo, useState } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import 'katex/dist/katex.min.css'

export interface MarkdownRendererProps {
  content: string
  compact?: boolean
  inline?: boolean
}

const REMARK_PLUGINS = [remarkGfm, remarkMath]
const REHYPE_PLUGINS: [typeof rehypeKatex, { throwOnError: boolean; strict: boolean }][] = [
  [rehypeKatex, { throwOnError: false, strict: false }],
]

/** 将非代码区域中的 \(...\) 与 \[...\] 转换为 remark-math 识别的 $...$ / $$...$$ */
function normalizeMathDelimiters(raw: string): string {
  const segments = raw.split(/(```[\s\S]*?```|`[^`\n]+`)/g)
  return segments
    .map((seg, index) => {
      if (index % 2 === 1) return seg
      return seg
        .replace(/\\\[([\s\S]+?)\\\]/g, (_m, inner: string) => `$$${inner}$$`)
        .replace(/\\\((.+?)\\\)/g, (_m, inner: string) => `$${inner}$`)
    })
    .join('')
}

function CodeBlock({
  code,
  language,
}: {
  code: string
  language: string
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
    <div className="my-3 overflow-hidden rounded-md border border-line-subtle bg-surface-2">
      <div className="flex items-center justify-between border-b border-line-subtle bg-surface-3 px-3 py-1.5 text-meta text-fg-3">
        <span className="font-mono uppercase">{language || 'code'}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className={`cursor-pointer rounded-xs px-2 py-0.5 text-meta transition-colors ${
            copied
              ? 'bg-success-soft text-success'
              : 'text-fg-2 hover:bg-surface-2 hover:text-fg-1'
          }`}
        >
          {copied ? '已复制' : '复制代码'}
        </button>
      </div>
      <pre className="dark-scroll overflow-x-auto p-3 text-meta leading-6 text-fg-1">
        <code className="font-mono code-no-ligatures">{code}</code>
      </pre>
    </div>
  )
}

function MarkdownRenderer({
  content,
  compact = false,
  inline = false,
}: MarkdownRendererProps) {
  const bodyText = inline ? 'text-inherit' : compact ? 'text-fg-2' : 'text-fg-1'
  const pSpacing = compact ? 'my-1.5 text-body' : 'my-3 text-read'
  const liSpacing = compact ? 'text-body' : 'text-read'
  const normalizedContent = useMemo(
    () => normalizeMathDelimiters(content),
    [content],
  )

  const components = useMemo<Components>(
    () => ({
      h1: ({ children }) => (
        <h3 className="mt-5 mb-2.5 text-read font-semibold text-fg-1 first:mt-0">
          {children}
        </h3>
      ),
      h2: ({ children }) => (
        <h4 className="mt-4 mb-2 text-read font-semibold text-fg-1 first:mt-0">
          {children}
        </h4>
      ),
      h3: ({ children }) => (
        <h5 className="mt-3.5 mb-1.5 text-body font-semibold text-fg-1 first:mt-0">
          {children}
        </h5>
      ),
      h4: ({ children }) => (
        <h6 className="mt-3 mb-1 text-body font-semibold text-fg-2 first:mt-0">
          {children}
        </h6>
      ),
      p: ({ children }) =>
        inline ? (
          <span>{children}</span>
        ) : (
          <p className={`${pSpacing} ${bodyText}`}>{children}</p>
        ),
      ul: ({ children }) => (
        <ul className={`my-2 list-disc space-y-1 pl-5 ${bodyText}`}>
          {children}
        </ul>
      ),
      ol: ({ children }) => (
        <ol className={`my-2 list-decimal space-y-1 pl-5 ${bodyText}`}>
          {children}
        </ol>
      ),
      li: ({ children }) => (
        <li className={`${liSpacing} ${bodyText}`}>{children}</li>
      ),
      strong: ({ children }) => (
        <strong
          className={`font-semibold ${inline ? 'text-inherit' : 'text-fg-1'}`}
        >
          {children}
        </strong>
      ),
      a: ({ children, href }) => (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="text-accent underline decoration-accent/50 underline-offset-4 hover:text-accent-hover"
        >
          {children}
        </a>
      ),
      blockquote: ({ children }) => (
        <blockquote className="my-3 rounded-r-sm border-l-2 border-accent bg-surface-2 px-4 py-2 text-body text-fg-2">
          {children}
        </blockquote>
      ),
      hr: () => <hr className="my-4 border-t border-line-subtle" />,
      table: ({ children }) => (
        <div className="my-3 overflow-x-auto rounded-sm border border-line-subtle">
          <table className={`w-full border-collapse text-body ${bodyText}`}>
            {children}
          </table>
        </div>
      ),
      thead: ({ children }) => <thead className="bg-surface-2">{children}</thead>,
      th: ({ children }) => (
        <th className="border border-line-subtle px-3 py-2 text-left font-semibold text-fg-1">
          {children}
        </th>
      ),
      td: ({ children }) => (
        <td className="border border-line-subtle px-3 py-2 align-top">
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
            />
          )
        }

        return (
          <code
            className={`code-no-ligatures rounded-xs bg-surface-3 px-1.5 py-0.5 font-mono text-meta ${
              inline ? 'text-fg-1' : 'text-accent'
            }`}
          >
            {children}
          </code>
        )
      },
    }),
    [bodyText, inline, liSpacing, pSpacing],
  )

  const markdownElement = (
    <ReactMarkdown
      remarkPlugins={REMARK_PLUGINS}
      rehypePlugins={REHYPE_PLUGINS}
      components={components}
    >
      {normalizedContent}
    </ReactMarkdown>
  )

  if (inline) {
    return <span className="inline-markdown inline">{markdownElement}</span>
  }

  return <div className={bodyText}>{markdownElement}</div>
}

export default memo(MarkdownRenderer)
