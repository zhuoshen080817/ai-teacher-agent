import { sanitizeBoardItemHtml, type BeatKind, type TeachingBeat } from './keywordTrigger'

export interface BeatKindMeta {
  label: string
  prefix: string
  border: string
  badge: string
  cardBg: string
  accentHex: string
  mono: boolean
}

export const BEAT_KIND_META: Record<BeatKind, BeatKindMeta> = {
  concept: {
    label: '核心概念',
    prefix: '◆',
    border: 'border-l-[#f3c969]',
    badge: 'text-[#f3c969] bg-[#f3c969]/12 border-[#f3c969]/30',
    cardBg: 'bg-white/[0.03]',
    accentHex: '#f3c969',
    mono: false,
  },
  formula: {
    label: '关键公式',
    prefix: '∑',
    border: 'border-l-amber-400',
    badge: 'text-amber-200 bg-amber-400/12 border-amber-400/30',
    cardBg: 'bg-amber-400/[0.03]',
    accentHex: '#fbbf24',
    mono: true,
  },
  code: {
    label: '代码要点',
    prefix: '</>',
    border: 'border-l-sky-400',
    badge: 'text-sky-200 bg-sky-400/12 border-sky-400/30',
    cardBg: 'bg-[#090b0e]/85',
    accentHex: '#38bdf8',
    mono: true,
  },
  warning: {
    label: '易错避坑',
    prefix: '!',
    border: 'border-l-rose-400',
    badge: 'text-rose-200 bg-rose-400/12 border-rose-400/30',
    cardBg: 'bg-rose-500/[0.04]',
    accentHex: '#fb7185',
    mono: false,
  },
  step: {
    label: '推导步骤',
    prefix: '→',
    border: 'border-l-emerald-400',
    badge: 'text-emerald-200 bg-emerald-400/12 border-emerald-400/30',
    cardBg: 'bg-emerald-500/[0.03]',
    accentHex: '#34d399',
    mono: false,
  },
}

/** 把 beats 转为可持久收藏与回放的干净静态 HTML 快照。 */
export function beatsToStaticHtml(
  beats: TeachingBeat[],
  trigger = 'reveal-beat',
): string {
  const escape = (str: string) =>
    str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')

  const cards = beats
    .map((beat, idx) => {
      const meta = BEAT_KIND_META[beat.kind] ?? BEAT_KIND_META.concept
      const isMono = meta.mono
      const bodyHtml = sanitizeBoardItemHtml(beat.board_html || beat.board)
      const bgStyle =
        beat.kind === 'code'
          ? 'rgba(9,11,14,0.85)'
          : beat.kind === 'warning'
            ? 'rgba(244,63,94,0.05)'
            : beat.kind === 'formula'
              ? 'rgba(251,191,36,0.04)'
              : beat.kind === 'step'
                ? 'rgba(52,211,153,0.04)'
                : 'rgba(255,255,255,0.03)'
      return (
        `<div class="${trigger}" style="--i:${idx};opacity:0;border-left:3px solid ${meta.accentHex};` +
        `background:${bgStyle};padding:16px 20px;border-radius:12px;border-top:1px solid rgba(255,255,255,0.07);` +
        `border-right:1px solid rgba(255,255,255,0.07);border-bottom:1px solid rgba(255,255,255,0.07);">` +
        `<div style="font-size:12px;color:${meta.accentHex};margin-bottom:6px;letter-spacing:0.06em;font-weight:600;">` +
        `${escape(meta.prefix)} ${escape(meta.label)}</div>` +
        `<div style="font-size:18px;line-height:1.6;color:#f4f4f5;font-variant-ligatures:none;font-feature-settings:'liga' 0,'calt' 0;font-family:${
          isMono ? "'Cascadia Code','JetBrains Mono',Consolas,monospace" : 'inherit'
        };">${bodyHtml || escape(beat.board)}</div></div>`
      )
    })
    .join('')

  return (
    `<style>.${trigger}{opacity:0;transform:translateY(8px);}` +
    `.${trigger}.is-active{animation:cbIn .45s ease forwards;animation-delay:calc(var(--i) * 110ms);}` +
    `@keyframes cbIn{from{opacity:0;transform:translateY(8px);}to{opacity:1;transform:none;}}` +
    `code{font-family:'Cascadia Code','JetBrains Mono',Consolas,monospace;font-variant-ligatures:none;font-feature-settings:'liga' 0,'calt' 0;` +
    `background:rgba(255,255,255,0.08);padding:2px 6px;border-radius:6px;font-size:0.92em;}` +
    `mark{background:rgba(243,201,105,0.22);color:#fde68a;padding:1px 6px;border-radius:4px;}</style>` +
    `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px;padding:12px 4px;">${cards}</div>`
  )
}

export interface ValidationResult {
  valid: boolean
  reason: string
  plainLines: string[]
}

function extractPlainLines(htmlCode: string, fallbackText?: string): string[] {
  const withoutStyleAndScript = htmlCode
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '\n')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '\n')
    .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/pre)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")

  const lines = withoutStyleAndScript
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)

  if (lines.length > 0) return lines

  const fallback = (fallbackText ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  return fallback.length > 0 ? fallback : ['板书内容已转为文本模式展示。']
}

function hasBalancedCssBraces(css: string): boolean {
  let depth = 0
  let inSingle = false
  let inDouble = false
  let inComment = false

  for (let i = 0; i < css.length; i += 1) {
    const ch = css[i]
    const next = css[i + 1]
    if (inComment) {
      if (ch === '*' && next === '/') {
        inComment = false
        i += 1
      }
      continue
    }
    if (!inSingle && !inDouble && ch === '/' && next === '*') {
      inComment = true
      i += 1
      continue
    }
    if (ch === '\\' && (inSingle || inDouble)) {
      i += 1
      continue
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle
      continue
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble
      continue
    }
    if (inSingle || inDouble) continue
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth < 0) return false
    }
  }
  return depth === 0 && !inSingle && !inDouble && !inComment
}

/** 渲染前静态防御校验：拦截未闭合 style、严重 CSS 语法错乱或无可视内容的坏 HTML。 */
export function validateBoardHtml(
  htmlCode: string,
  fallbackText?: string,
): ValidationResult {
  const plainLines = extractPlainLines(htmlCode, fallbackText)
  const raw = (htmlCode || '').trim()
  if (!raw) {
    return { valid: false, reason: '板书 HTML 内容为空', plainLines }
  }

  const styleOpens = (raw.match(/<style\b[^>]*>/gi) ?? []).length
  const styleCloses = (raw.match(/<\/style\s*>/gi) ?? []).length
  if (styleOpens !== styleCloses) {
    return {
      valid: false,
      reason: '检测到未闭合的 <style> 标签',
      plainLines,
    }
  }

  const styleBlocks = raw.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)
  for (const match of styleBlocks) {
    if (!hasBalancedCssBraces(match[1] ?? '')) {
      return {
        valid: false,
        reason: '检测到板书 CSS 样式括号或注释语法异常',
        plainLines,
      }
    }
  }

  if (typeof DOMParser !== 'undefined') {
    try {
      const parser = new DOMParser()
      const doc = parser.parseFromString(raw, 'text/html')
      const body = doc.body
      const hasSvg = Boolean(body?.querySelector('svg'))
      const textContent = (body?.textContent ?? '').replace(/\s+/g, '').trim()
      if (!hasSvg && textContent.length === 0) {
        return {
          valid: false,
          reason: '解析后未发现可视文本或图形节点',
          plainLines,
        }
      }
    } catch {
      return {
        valid: false,
        reason: '浏览器 DOM 解析异常',
        plainLines,
      }
    }
  }

  return { valid: true, reason: '', plainLines }
}
