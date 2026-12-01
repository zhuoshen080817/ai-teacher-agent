import { useMemo } from 'react'

export interface LiveCaptionProps {
  /** 当前正在播报的那一句完整文本（逐句呈现，不铺满整段） */
  sentence: string
  /** 当前音频播放进度 0..1；传入 null 时直接展示 sentence（如流式蹦字或待开始提示） */
  progressRatio: number | null
  /** 是否正在流式输出或朗读中（用于展示打字机光标） */
  isActive: boolean
  /** 默认占位提示 */
  placeholder?: string
  /** 聚焦标签 */
  focusLabel?: string
}

/**
 * 逐句流式打字机字幕组件：
 * - 严格只展示当前正在朗读的一句，绝不整段铺屏；
 * - TTS 读到第一个字开始，随音频播放进度 progressRatio 逐字浮现。
 */
export default function LiveCaption({
  sentence,
  progressRatio,
  isActive,
  placeholder = '点击「开始上课」，老师会边写板书边逐句讲解',
  focusLabel,
}: LiveCaptionProps) {
  const displayText = useMemo(() => {
    const clean = (sentence || '').trim()
    if (!clean) return ''
    if (progressRatio === null) return clean
    const chars = Array.from(clean)
    if (chars.length === 0) return ''
    // 音频一开始即浮现首字，随进度线性推进至末尾
    const visibleCount = Math.max(
      1,
      Math.min(chars.length, Math.ceil(chars.length * Math.max(0.02, progressRatio))),
    )
    return chars.slice(0, visibleCount).join('')
  }, [sentence, progressRatio])

  const showCursor = isActive && Boolean(displayText)

  return (
    <div className="relative mt-4 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3">
      <div className="flex items-center justify-between gap-2 text-[11px] uppercase tracking-[0.18em] text-slate-500">
        <div className="flex items-center gap-2">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              isActive ? 'animate-pulse bg-[#f3c969]' : 'bg-slate-400/70'
            }`}
          />
          实时字幕 · 逐句同步
        </div>
        {isActive && progressRatio !== null && (
          <span className="text-[10px] tracking-normal text-slate-500">
            语音打字机同步中
          </span>
        )}
      </div>

      <p className="mt-1.5 min-h-[2.25rem] text-base leading-7 text-slate-100">
        {displayText || (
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
        <p className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] text-slate-300">
          <span className="h-1 w-1 rounded-full bg-[#f3c969]" />
          正在聚焦：{focusLabel}
        </p>
      )}
    </div>
  )
}
