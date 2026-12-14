import { Fragment, memo, useMemo } from 'react'
import { sliceSpokenText } from '../lib/keywordTrigger'

export interface LiveCaptionProps {
  sentence: string
  progressRatio: number | null
  isActive?: boolean
  matchedKeywords?: string[]
  placeholder?: string
  focusLabel?: string
}

function renderSegments(
  text: string,
  keywords: string[],
  baseClass: string,
) {
  const unique = Array.from(
    new Set(keywords.map((k) => k.trim()).filter((k) => k.length >= 2)),
  ).sort((a, b) => b.length - a.length)

  if (!text || unique.length === 0) {
    return <span className={baseClass}>{text}</span>
  }

  const escaped = unique.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const pattern = new RegExp(`(${escaped.join('|')})`, 'gi')
  const parts = text.split(pattern)

  return parts.map((part, idx) => {
    const isHit = unique.some((k) => k.toLowerCase() === part.toLowerCase())
    if (isHit) {
      return (
        <span
          key={`kw-${idx}`}
          className="text-accent underline decoration-accent underline-offset-4"
        >
          {part}
        </span>
      )
    }
    return (
      <span key={`tx-${idx}`} className={baseClass}>
        {part}
      </span>
    )
  })
}

function LiveCaption({
  sentence,
  progressRatio,
  matchedKeywords = [],
  placeholder = '点击「开始上课」，老师会边讲边凭关键词书写黑板',
}: LiveCaptionProps) {
  const spokenPrefix = useMemo(
    () => sliceSpokenText(sentence, progressRatio),
    [sentence, progressRatio],
  )

  if (!sentence) {
    return (
      <p className="line-clamp-2 text-subtitle font-medium text-fg-3">
        {placeholder}
      </p>
    )
  }

  const spokenLen = spokenPrefix.length
  const spokenPart = sentence.slice(0, spokenLen)
  const unreadPart = sentence.slice(spokenLen)

  return (
    <p className="line-clamp-2 text-subtitle font-medium">
      {spokenPart && (
        <Fragment>{renderSegments(spokenPart, matchedKeywords, 'text-fg-1')}</Fragment>
      )}
      {unreadPart && (
        <Fragment>{renderSegments(unreadPart, matchedKeywords, 'text-fg-3')}</Fragment>
      )}
    </p>
  )
}

export default memo(LiveCaption)
