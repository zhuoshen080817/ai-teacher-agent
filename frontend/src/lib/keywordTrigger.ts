export type BeatKind = 'concept' | 'formula' | 'code' | 'warning' | 'step'

export interface TeachingBeat {
  id: string
  speech_text: string
  speech: string
  board_html: string
  board: string
  trigger_keywords: string[]
  kind: BeatKind
}

export interface KeywordMatchHit {
  id: string
  keyword: string
}

const STRIP_MATCH_PATTERN =
  /[\s,，。！？!?;；:：、'"“”‘’()（）【】[\]<>《》…·`~]+/g

const STOP_WORDS = new Set([
  '这个',
  '那个',
  '就是',
  '其实',
  '一块',
  '一个',
  '我们',
  '大家',
  '可以',
  '怎么',
  '什么',
  '这里',
  '那里',
  '如果',
  '因为',
  '所以',
  '但是',
  '然后',
  '因此',
  '比如',
  '例如',
])

/** 统一归一化文本（去空白与标点、转小写），提升中英文及代码符号的关键词命中率。 */
export function normalizeMatchText(text: string): string {
  return (text || '').toLowerCase().replace(STRIP_MATCH_PATTERN, '')
}

/** 与 LiveCaption 共用的逐字切分算法：保证字幕吐出某词的瞬间即触发对应板书。 */
export function sliceSpokenText(sentence: string, ratio: number | null): string {
  const clean = (sentence || '').trim()
  if (!clean) return ''
  if (ratio === null) return clean
  const chars = Array.from(clean)
  if (chars.length === 0) return ''
  const visibleCount = Math.max(
    1,
    Math.min(chars.length, Math.ceil(chars.length * Math.max(0.02, ratio))),
  )
  return chars.slice(0, visibleCount).join('')
}

/** 对极简板书 HTML 进行前端二次防御，移除危险脚本/事件/外链样式，保证瞬间安全渲染。 */
export function sanitizeBoardItemHtml(raw: string): string {
  let cleaned = (raw || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<(?:style|iframe|object|embed)\b[^>]*>[\s\S]*?<\/(?:style|iframe|object|embed)>/gi, '')
    .replace(/<(?:style|iframe|object|embed)\b[^>]*/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '')
    .trim()

  if (!cleaned) return ''
  if (!cleaned.includes('<')) {
    const escaped = cleaned
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
    return `<div class="board-item">${escaped}</div>`
  }
  return cleaned.slice(0, 600)
}

/** 从纯文本或 HTML 中提取兜底触发词，兼容缺失 trigger_keywords 的历史数据。 */
export function extractFallbackKeywords(boardText: string, speechText: string): string[] {
  const plainBoard = boardText.replace(/<[^>]+>/g, ' ')
  const results: string[] = []
  const seen = new Set<string>()
  const tokenRegex = /[A-Za-z_][A-Za-z0-9_*&.\->]*|[\u4e00-\u9fff]{2,8}/g

  for (const source of [plainBoard, speechText]) {
    const matches = source.match(tokenRegex) ?? []
    for (const token of matches) {
      const kw = token.trim()
      if (kw.length < 2 || kw.length > 16 || STOP_WORDS.has(kw)) continue
      const low = kw.toLowerCase()
      if (seen.has(low)) continue
      seen.add(low)
      results.push(kw)
      if (results.length >= 4) return results
    }
  }
  return results
}

/**
 * 核心关键字触发检测：
 * 监听当前累计已播出的流式字幕文本，命中任意尚未触发条目的 trigger_keywords 即刻返回，
 * 确保板书「因为说到了这个词才出现」，而非按固定时间轴切分。
 */
export function matchKeywordTriggers(
  spokenSoFar: string,
  items: TeachingBeat[],
  alreadyTriggeredIds: Set<string>,
): KeywordMatchHit[] {
  const normalizedSpoken = normalizeMatchText(spokenSoFar)
  if (!normalizedSpoken) return []

  const hits: KeywordMatchHit[] = []
  for (const item of items) {
    if (alreadyTriggeredIds.has(item.id)) continue
    const keywords = item.trigger_keywords ?? []
    for (const rawKw of keywords) {
      const kw = rawKw.trim()
      const normKw = normalizeMatchText(kw)
      if (!normKw) continue
      if (normalizedSpoken.includes(normKw)) {
        hits.push({ id: item.id, keyword: kw })
        break
      }
    }
  }
  return hits
}
