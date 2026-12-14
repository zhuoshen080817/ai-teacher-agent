import { memo, useEffect, useMemo, useState } from 'react'
import MarkdownView from './MarkdownView'
import { FONTS, MERMAID_THEME_VARS } from '../styles/tokens'

const MERMAID_STARTERS = [
  'flowchart',
  'graph',
  'mindmap',
  'sequenceDiagram',
  'classDiagram',
  'stateDiagram',
  'erDiagram',
  'gantt',
  'pie',
  'journey',
  'timeline',
  'gitGraph',
  'quadrantChart',
  'requirementDiagram',
  'sankey-beta',
  'xychart-beta',
  'block-beta',
  'architecture-beta',
  'packet-beta',
  'C4Context',
]

const C_KEYWORDS = [
  'int',
  'float',
  'double',
  'char',
  'void',
  'long',
  'short',
  'unsigned',
  'signed',
  'const',
  'static',
  'struct',
  'union',
  'typedef',
  'enum',
  'return',
  'if',
  'else',
  'for',
  'while',
  'do',
  'switch',
  'case',
  'break',
  'continue',
  'sizeof',
  'include',
  'define',
  'printf',
  'scanf',
  'malloc',
  'free',
  'NULL',
  'true',
  'false',
  'class',
  'public',
  'private',
  'protected',
  'new',
  'delete',
  'using',
  'namespace',
  'std',
]

const PYTHON_KEYWORDS = [
  'def',
  'class',
  'return',
  'if',
  'elif',
  'else',
  'for',
  'while',
  'in',
  'not',
  'and',
  'or',
  'import',
  'from',
  'as',
  'try',
  'except',
  'finally',
  'with',
  'lambda',
  'yield',
  'global',
  'nonlocal',
  'pass',
  'break',
  'continue',
  'None',
  'True',
  'False',
  'self',
  'print',
  'len',
  'range',
  'list',
  'dict',
  'set',
  'tuple',
]

const LANGUAGE_LABELS: Record<string, string> = {
  c: 'C',
  cpp: 'C++',
  'c++': 'C++',
  python: 'Python',
  py: 'Python',
  js: 'JavaScript',
  javascript: 'JavaScript',
  ts: 'TypeScript',
  typescript: 'TypeScript',
  java: 'Java',
  sql: 'SQL',
  bash: 'Bash',
  shell: 'Shell',
  go: 'Go',
  rust: 'Rust',
  html: 'HTML',
  css: 'CSS',
  json: 'JSON',
}

type MermaidModule = typeof import('mermaid').default

let mermaidPromise: Promise<MermaidModule> | null = null

async function loadMermaid(): Promise<MermaidModule> {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid')
      .then((mod) => {
        const mermaid = mod.default
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'loose',
          theme: 'dark',
          fontFamily: FONTS.sans,
          themeVariables: {
            background: 'transparent',
            ...MERMAID_THEME_VARS,
          },
          flowchart: { curve: 'basis', padding: 12 },
          mindmap: { padding: 8 },
        })
        return mermaid
      })
      .catch((err) => {
        mermaidPromise = null
        throw err
      })
  }

  return mermaidPromise
}

type BoardContent =
  | { kind: 'mermaid'; code: string }
  | { kind: 'code'; code: string; language: string }
  | { kind: 'text'; lines: string[] }

function looksLikeMermaid(code: string) {
  const firstLine = code
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith('%%'))

  if (!firstLine) return false
  return MERMAID_STARTERS.some((starter) => firstLine.startsWith(starter))
}

function quoteMermaidLabel(text: string) {
  const trimmed = text.trim()
  if (!trimmed) return '""'
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) return trimmed
  return `"${trimmed.replace(/"/g, "'").replace(/\r?\n/g, ' ')}"`
}

/** 给 flowchart / graph 中未加引号的节点文本补上双引号。 */
function sanitizeFlowchartLabels(code: string) {
  let result = code

  // 长形状优先处理，避免被后面的简单括号规则误匹配
  result = result.replace(
    /([A-Za-z0-9_]+)\[\(([^()\n]*?)\)\]/g,
    (_, id: string, text: string) => `${id}([${quoteMermaidLabel(text)}])`,
  )
  result = result.replace(
    /([A-Za-z0-9_]+)\[\(([^[\]\n]*?)\)\]/g,
    (_, id: string, text: string) => `${id}[(${quoteMermaidLabel(text)})]`,
  )
  result = result.replace(
    /([A-Za-z0-9_]+)\[\[([^[\]\n]*?)\]\]/g,
    (_, id: string, text: string) => `${id}[[${quoteMermaidLabel(text)}]]`,
  )
  result = result.replace(
    /([A-Za-z0-9_]+)\(\(([^()\n]*?)\)\)/g,
    (_, id: string, text: string) => `${id}((${quoteMermaidLabel(text)}))`,
  )
  result = result.replace(
    /([A-Za-z0-9_]+)\{\{([^{}\n]*?)\}\}/g,
    (_, id: string, text: string) => `${id}{{${quoteMermaidLabel(text)}}}`,
  )
  result = result.replace(
    /([A-Za-z0-9_]+)\[([^[\]\n]*?)\]/g,
    (_, id: string, text: string) => `${id}[${quoteMermaidLabel(text)}]`,
  )
  result = result.replace(
    /([A-Za-z0-9_]+)\(([^()\n]*?)\)/g,
    (_, id: string, text: string) => `${id}(${quoteMermaidLabel(text)})`,
  )
  result = result.replace(
    /([A-Za-z0-9_]+)\{([^{}\n]*?)\}/g,
    (_, id: string, text: string) => `${id}{${quoteMermaidLabel(text)}}`,
  )
  result = result.replace(
    /([A-Za-z0-9_]+)>([^\]\n]*?)\]/g,
    (_, id: string, text: string) => `${id}>${quoteMermaidLabel(text)}]`,
  )

  // 边标签 |文本| 也补引号
  result = result.replace(/\|([^|\n]+?)\|/g, (match, text: string) => {
    const trimmed = text.trim()
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) return match
    return `|${quoteMermaidLabel(trimmed)}|`
  })

  return result
}

/** mindmap 中裸露的方括号/花括号改成全角字符，避免被解析成形状语法。 */
function sanitizeMindmap(code: string) {
  return code
    .split('\n')
    .map((line) => {
      const match = line.match(/^(\s*)(.*)$/)
      if (!match) return line

      const indent = match[1]
      const body = match[2]
      const trimmed = body.trim()
      if (
        !trimmed ||
        /^(mindmap|%%|classDef|style|direction)\b/i.test(trimmed) ||
        /^(\(\(|\(|\[\[|\[|\)\)|\{\{|>)/.test(trimmed)
      ) {
        return line
      }

      return `${indent}${body
        .replace(/\[/g, '［')
        .replace(/\]/g, '］')
        .replace(/\{/g, '｛')
        .replace(/\}/g, '｝')}`
    })
    .join('\n')
}

function sanitizeMermaid(code: string) {
  const trimmed = code.trim()
  if (/^mindmap\b/i.test(trimmed)) {
    return sanitizeMindmap(trimmed)
  }
  if (/^(flowchart|graph)\b/i.test(trimmed)) {
    return sanitizeFlowchartLabels(trimmed)
  }
  return trimmed
}

function guessCodeLanguage(code: string) {
  if (/^#include|int\s+main\s*\(|printf\s*\(/m.test(code)) return 'c'
  if (/^(def|class)\s+\w+|print\s*\(/m.test(code)) return 'python'
  return ''
}

function detectBoardContent(raw: string): BoardContent {
  const content = raw.trim()
  if (!content) return { kind: 'text', lines: [] }

  const fence = content.match(
    /```([A-Za-z0-9_+#.-]*)[ \t]*\r?\n([\s\S]*?)```/,
  )

  if (fence) {
    const language = fence[1].toLowerCase()
    const code = fence[2].trim()

    if (language === 'mermaid' || language === 'mmd' || looksLikeMermaid(code)) {
      return { kind: 'mermaid', code }
    }

    return { kind: 'code', code, language: language || 'text' }
  }

  if (looksLikeMermaid(content)) {
    return { kind: 'mermaid', code: content }
  }

  const guessed = guessCodeLanguage(content)
  if (guessed) {
    return { kind: 'code', code: content, language: guessed }
  }

  return {
    kind: 'text',
    lines: content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
  }
}

function escapeHtml(text: string) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function highlightCode(raw: string, language: string) {
  const escaped = escapeHtml(raw)
  const isPython = language === 'python' || language === 'py'
  const keywords = isPython ? PYTHON_KEYWORDS : C_KEYWORDS
  const keywordPattern = keywords.join('|')

  const commentPattern = isPython
    ? String.raw`#[^\n]*`
    : String.raw`\/\/[^\n]*|\/\*[\s\S]*?\*\/`
  const stringPattern = String.raw`"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'`

  const pattern = new RegExp(
    `(${commentPattern})|(${stringPattern})|(\\b(?:${keywordPattern})\\b)|(\\b\\d+(?:\\.\\d+)?\\b)`,
    'g',
  )

  return escaped.replace(
    pattern,
    (match, comment, string, keyword, number) => {
      if (comment) return `<span class="tok-comment">${comment}</span>`
      if (string) return `<span class="tok-string">${string}</span>`
      if (keyword) return `<span class="tok-keyword">${keyword}</span>`
      if (number) return `<span class="tok-number">${number}</span>`
      return match
    },
  )
}

function highlightMermaidSource(raw: string) {
  return escapeHtml(raw)
    .replace(
      /(--&gt;|--&gt;|-->|-\.-&gt;|==&gt;|--x|--o)/g,
      '<span class="tok-arrow">$1</span>',
    )
    .replace(
      /\b(flowchart|graph|mindmap|sequenceDiagram|classDiagram|stateDiagram|erDiagram|subgraph|end)\b/g,
      '<span class="tok-keyword">$1</span>',
    )
    .replace(/(\|[^|\n]*\|)/g, '<span class="tok-string">$1</span>')
}

function languageLabel(language: string) {
  return LANGUAGE_LABELS[language.toLowerCase()] ?? (language || '代码')
}

interface LectureBoardProps {
  content: string
  segmentIndex: number
  isActive?: boolean
  highlightLines?: number[]
  focusLabel?: string
  fill?: boolean
  headless?: boolean
}

function LectureBoard({
  content,
  segmentIndex,
  isActive = false,
  highlightLines,
  focusLabel,
  fill = false,
  headless = false,
}: LectureBoardProps) {
  const parsed = useMemo(() => detectBoardContent(content), [content])
  const [mermaidState, setMermaidState] = useState<{
    code: string
    svg: string
    error: string
  } | null>(null)
  const svg =
    parsed.kind === 'mermaid' && mermaidState?.code === parsed.code
      ? mermaidState.svg
      : ''
  const renderError =
    parsed.kind === 'mermaid' && mermaidState?.code === parsed.code
      ? mermaidState.error
      : ''
  const highlightedLines = useMemo(
    () =>
      new Set(
        (highlightLines ?? []).filter(
          (line) => Number.isFinite(line) && line > 0,
        ),
      ),
    [highlightLines],
  )

  useEffect(() => {
    if (parsed.kind !== 'mermaid') return

    const targetCode = parsed.code
    const controller = new AbortController()
    const idBase = `lecture-mermaid-${Math.random().toString(36).slice(2, 10)}`

    const candidates = [targetCode, sanitizeMermaid(targetCode)].filter(
      (code, index, list) => list.indexOf(code) === index,
    )

    async function renderMermaid() {
      let mermaid: MermaidModule
      try {
        mermaid = await loadMermaid()
      } catch {
        if (controller.signal.aborted) return
        setMermaidState({
          code: targetCode,
          svg: '',
          error: '图表引擎加载失败，已为你优化为源码板书',
        })
        return
      }

      for (let index = 0; index < candidates.length; index += 1) {
        if (controller.signal.aborted) return

        const id = `${idBase}-${index}`
        try {
          const result = await mermaid.render(id, candidates[index])
          if (controller.signal.aborted) return
          setMermaidState({ code: targetCode, svg: result.svg, error: '' })
          return
        } catch {
          document.getElementById(id)?.remove()
          document.getElementById(`d${id}`)?.remove()
        }
      }

      if (controller.signal.aborted) return
      setMermaidState({
        code: targetCode,
        svg: '',
        error: '图表语法无法自动修复，已为你优化为源码板书',
      })
    }

    void renderMermaid()

    return () => {
      controller.abort()
    }
  }, [parsed])

  const badge =
    parsed.kind === 'mermaid'
      ? 'Mermaid 图表'
      : parsed.kind === 'code'
        ? `${languageLabel(parsed.language)} 代码`
        : '板书要点'

  return (
    <div
      className={
        headless
          ? `lecture-board ${fill ? 'flex h-full w-full flex-col' : ''}`
          : `lecture-board overflow-hidden rounded-md border transition-colors duration-300 ${
              isActive ? 'border-line-strong' : 'border-line-subtle'
            } ${fill ? 'flex h-full w-full flex-col' : ''}`
      }
    >
      {!headless && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle bg-surface-2 px-4 py-2">
          <div className="flex items-center gap-2 text-meta text-fg-3">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isActive ? 'bg-accent' : 'bg-fg-3'
              }`}
            />
            动态板书
          </div>
          <div className="flex items-center gap-2">
            {focusLabel && (
              <span className="max-w-[220px] truncate rounded-xs bg-surface-3 px-2 py-0.5 text-meta text-fg-2">
                {focusLabel}
              </span>
            )}
            <span className="text-meta text-fg-3">
              第 {segmentIndex + 1} 段
            </span>
            <span className="rounded-xs bg-surface-3 px-2 py-0.5 text-meta text-fg-2">
              {badge}
            </span>
          </div>
        </div>
      )}

      <div
        className={`dark-scroll overflow-x-hidden overflow-y-auto bg-transparent ${
          fill ? 'flex-1 px-4 py-4 lg:px-8 lg:py-6' : 'max-h-[450px] min-h-[240px] p-4 lg:p-6'
        }`}
      >
        {parsed.kind === 'mermaid' &&
          (svg ? (
            <div
              className="board-mermaid flex min-h-[320px] items-center justify-center"
              dangerouslySetInnerHTML={{ __html: svg }}
            />
          ) : (
            <div>
              {renderError ? (
                <div className="mb-3 flex items-center gap-2 rounded-sm bg-surface-2 px-3 py-2 text-meta text-fg-2">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                  {renderError}
                </div>
              ) : (
                <p className="mb-3 text-meta text-fg-3">正在渲染图表…</p>
              )}
              <pre className="board-code dark-scroll overflow-x-auto rounded-md border border-line-subtle bg-surface-1 p-3">
                <code
                  dangerouslySetInnerHTML={{
                    __html: highlightMermaidSource(
                      sanitizeMermaid(parsed.code),
                    ),
                  }}
                />
              </pre>
            </div>
          ))}

        {parsed.kind === 'code' && (
          <div className="board-code dark-scroll overflow-x-auto">
            {parsed.code.split('\n').map((line, index) => {
              const isHighlighted = highlightedLines.has(index + 1)

              return (
                <div
                  key={`code-line-${index}`}
                  className={`flex gap-3 rounded-xs px-2 py-0.5 transition-colors ${
                    isHighlighted ? 'board-line-highlight' : ''
                  }`}
                >
                  <span
                    className={`w-7 shrink-0 select-none text-right tabular-nums ${
                      isHighlighted ? 'text-fg-1' : 'text-fg-3'
                    }`}
                  >
                    {index + 1}
                  </span>
                  <code
                    className="min-w-0 whitespace-pre"
                    dangerouslySetInnerHTML={{
                      __html:
                        highlightCode(line, parsed.language) || '&nbsp;',
                    }}
                  />
                </div>
              )
            })}
          </div>
        )}

        {parsed.kind === 'text' &&
          (parsed.lines.length > 0 ? (
            <div className="board-markdown">
              <MarkdownView content={content} variant="dark" />
            </div>
          ) : (
            <p className="text-ui text-fg-3">等待讲师书写板书…</p>
          ))}
      </div>
    </div>
  )
}

export default memo(LectureBoard)
