import { sanitizeBoardItemHtml, type BeatKind, type TeachingBeat } from './keywordTrigger'
import { COLORS, FONTS } from '../styles/tokens'

export interface BeatKindMeta {
  label: string
  prefix: string
  textClass: string
  mono: boolean
}

export const BEAT_KIND_META: Record<BeatKind, BeatKindMeta> = {
  concept: {
    label: '概念',
    prefix: '◆',
    textClass: 'text-chalk-gold',
    mono: false,
  },
  formula: {
    label: '公式',
    prefix: '∑',
    textClass: 'text-chalk-mint',
    mono: true,
  },
  code: {
    label: '代码',
    prefix: '</>',
    textClass: 'text-chalk-mint',
    mono: true,
  },
  warning: {
    label: '易错',
    prefix: '!',
    textClass: 'text-chalk-coral',
    mono: false,
  },
  step: {
    label: '推导',
    prefix: '→',
    textClass: 'text-chalk-sky',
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
      const labelColor = beat.kind === 'warning' ? COLORS.danger : COLORS.fg3
      const borderColor = idx === 0 ? COLORS.accent : COLORS.lineSubtle
      return (
        `<div class="${trigger}" style="--i:${idx};opacity:0;border-left:2px solid ${borderColor};` +
        `background:rgba(11,24,20,0.48);padding:16px 20px;border-radius:10px;">` +
        `<div style="font-size:12px;color:${labelColor};margin-bottom:6px;font-weight:500;">` +
        `${escape(meta.label)}</div>` +
        `<div style="font-size:16px;line-height:1.75;color:${COLORS.fg1};font-variant-ligatures:none;font-feature-settings:'liga' 0,'calt' 0;font-family:${
          isMono ? FONTS.mono : 'inherit'
        };">${bodyHtml || escape(beat.board)}</div></div>`
      )
    })
    .join('')

  return (
    `<style>.${trigger}{opacity:0;transform:translateY(8px);}` +
    `.${trigger}.is-active{animation:cbIn .42s cubic-bezier(0.22,1,0.36,1) forwards;animation-delay:calc(var(--i) * 110ms);}` +
    `@keyframes cbIn{from{opacity:0;transform:translateY(8px);}to{opacity:1;transform:none;}}` +
    `code{font-family:${FONTS.mono};font-variant-ligatures:none;font-feature-settings:'liga' 0,'calt' 0;` +
    `background:${COLORS.surface3};padding:2px 6px;border-radius:6px;font-size:0.92em;}` +
    `mark{background:${COLORS.accentSoft};color:${COLORS.accent};padding:1px 6px;border-radius:6px;}</style>` +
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
