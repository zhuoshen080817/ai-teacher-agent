import { Fragment, useMemo } from 'react'
import { sliceSpokenText } from '../lib/keywordTrigger'

export interface LiveCaptionProps {
  /** 当前正在播报的那一句完整文本（逐句呈现，不铺满整段） */
  sentence: string
  /** 当前音频播放进度 0..1；传入 null 时直接展示 sentence（如流式蹦字或待开始提示） */
  progressRatio: number | null
  /** 是否正在流式输出或朗读中（用于展示打字机光标） */
  isActive: boolean
  /** 当前句已经触发板书的关键词列表，在字幕中同步微高亮 */
  matchedKeywords?: string[]
  /** 默认占位提示 */
  placeholder?: string
  /** 聚焦标签 */
  focusLabel?: string
}

function renderHighlightedCaption(text: string, keywords: string[]) {
  const unique = Array.from(
    new Set(keywords.map((k) => k.trim()).filter((k) => k.length >= 2)),
  ).sort((a, b) => b.length - a.length)

  if (!text || unique.length === 0) return text

  const escaped = unique.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const pattern = new RegExp(`(${escaped.join('|')})`, 'gi')
  const parts = text.split(pattern)

  return parts.map((part, idx) => {
    const isHit = unique.some((k) => k.toLowerCase() === part.toLowerCase())
    if (isHit) {
      return (
        <span
          key={`kw-${idx}`}
          className="mx-0.5 rounded-md bg-[#f3c969]/15 px-1.5 py-0.5 font-medium text-[#fde68a] ring-1 ring-inset ring-[#f3c969]/35"
        >
          {part}
        </span>
      )
    }
    return <Fragment key={`tx-${idx}`}>{part}</Fragment>
  })
}

/**
 * 逐句流式打字机字幕组件：
 * - 严格只展示当前正在朗读的一句，绝不整段铺屏；
 * - TTS 读到第一个字开始逐字浮现，并在命中板书关键词时同步标亮。
 */
export default function LiveCaption({
  sentence,
  progressRatio,
  isActive,
  matchedKeywords = [],
  placeholder = '点击「开始上课」，老师会边讲边凭关键词书写黑板',
  focusLabel,
}: LiveCaptionProps) {
  const displayText = useMemo(
    () => sliceSpokenText(sentence, progressRatio),
    [sentence, progressRatio],
  )

  const showCursor = isActive && Boolean(displayText)
  const clampedRatio =
    progressRatio !== null
      ? Math.max(2, Math.min(100, Math.round(progressRatio * 100)))
      : null

  return (
    <div className="relative mt-3 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.035] px-4 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] tracking-[0.14em] text-slate-400">
        <div className="flex items-center gap-2 uppercase">
          {isActive ? (
            <span className="inline-flex items-end gap-0.5" aria-hidden="true">
              <span className="voice-wave-bar bg-[#f3c969] [animation-delay:0ms]" />
              <span className="voice-wave-bar bg-[#f3c969] [animation-delay:180ms]" />
              <span className="voice-wave-bar bg-[#f3c969] [animation-delay:340ms]" />
            </span>
          ) : (
            <span className="h-1.5 w-1.5 rounded-full bg-slate-500" />
          )}
          实时字幕 · 关键词联动
        </div>

        <div className="flex items-center gap-2 tracking-normal">
          {matchedKeywords.length > 0 && (
            <span className="rounded-full border border-[#f3c969]/25 bg-[#f3c969]/10 px-2 py-0.5 text-[10px] font-medium text-[#fde68a]">
              已联动 {matchedKeywords.length} 词
            </span>
          )}
          {isActive && (
            <span className="text-[10px] text-slate-400">
              {progressRatio !== null ? '语音打字机同步中' : '老师正在组织语言…'}
            </span>
          )}
        </div>
      </div>

      <p className="mt-1.5 min-h-[1.85rem] text-[15px] leading-7 text-slate-100">
        {displayText ? (
          renderHighlightedCaption(displayText, matchedKeywords)
        ) : (
          <span className="text-sm text-slate-400">{placeholder}</span>
        )}
        {showCursor && (
          <span
            className="caption-cursor ml-0.5 inline-block h-4 w-0.5 align-middle bg-[#f3c969]"
            aria-hidden="true"
          />
        )}
      </p>

      {focusLabel && (
        <p className="mt-1.5 inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 text-[11px] text-slate-300">
          <span className="h-1 w-1 rounded-full bg-[#f3c969]" />
          正在聚焦：{focusLabel}
        </p>
      )}

      {isActive && clampedRatio !== null && (
        <div className="mt-2 h-0.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
          <div
            className="h-full rounded-full bg-[#f3c969]/70 transition-[width] duration-150 ease-out"
            style={{ width: `${clampedRatio}%` }}
          />
        </div>
      )}
    </div>
  )
}
