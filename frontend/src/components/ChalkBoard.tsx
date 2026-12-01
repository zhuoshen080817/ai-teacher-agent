import { useEffect, useMemo, useRef } from 'react'
import { BEAT_KIND_META } from '../lib/boardUtils'
import {
  sanitizeBoardItemHtml,
  type BeatKind,
  type TeachingBeat,
} from '../lib/keywordTrigger'

export type { BeatKind, TeachingBeat }

interface ChalkBoardProps {
  beats: TeachingBeat[]
  /** 由关键字触发后已固定在当前黑板上的 beat id 列表 */
  triggeredIds: string[]
  /** 记录每条板书命中的触发词，便于学习者感知「说到哪写到哪」 */
  triggeredKeywordMap: Record<string, string>
  /** 最新刚长出来的板书 ID */
  activeBeatId: string | null
  segmentIndex: number
  pptPage?: number | null
  focusLabel?: string
  label?: string
  isActive?: boolean
}

/**
 * 基于关键字实时触发的极简动态黑板：
 * - 只有当老师语音/字幕命中 trigger_keywords 中任意关键词时，对应 board_html 才瞬间生长并固定在黑板上；
 * - 换页时强制清空上一页板书，只展示当前页已触发的要点。
 */
export default function ChalkBoard({
  beats,
  triggeredIds,
  triggeredKeywordMap,
  activeBeatId,
  segmentIndex,
  pptPage,
  focusLabel,
  label,
  isActive = false,
}: ChalkBoardProps) {
  const boardScrollRef = useRef<HTMLDivElement>(null)

  const visibleBeats = useMemo(() => {
    const byId = new Map(beats.map((item) => [item.id, item]))
    const ordered: TeachingBeat[] = []
    for (const id of triggeredIds) {
      const item = byId.get(id)
      if (item) ordered.push(item)
    }
    return ordered
  }, [beats, triggeredIds])

  const triggeredSet = useMemo(() => new Set(triggeredIds), [triggeredIds])

  useEffect(() => {
    if (visibleBeats.length === 0) return
    const frame = window.requestAnimationFrame(() => {
      const el = boardScrollRef.current
      if (!el) return
      if (el.scrollHeight > el.clientHeight + 8) {
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
      }
    })
    return () => window.cancelAnimationFrame(frame)
  }, [visibleBeats.length, activeBeatId])

  return (
    <div
      className={`lecture-board overflow-hidden rounded-2xl border transition-colors duration-300 ${
        isActive ? 'border-[#f3c969]/35' : 'border-white/10'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-white/[0.025] px-4 py-2">
        <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.16em] text-slate-400">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              isActive ? 'animate-pulse bg-[#f3c969]' : 'bg-slate-500'
            }`}
          />
          Board · 关键词触发黑板
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {typeof pptPage === 'number' && pptPage > 0 && (
            <span className="rounded-full border border-amber-200/20 bg-amber-200/10 px-2 py-0.5 text-[11px] text-amber-100">
              PPT 第 {pptPage} 页
            </span>
          )}
          {focusLabel && (
            <span className="max-w-[220px] truncate rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[11px] text-slate-300">
              {focusLabel}
            </span>
          )}
          <span className="text-[11px] text-slate-500">
            {label ?? `第 ${segmentIndex + 1} 页`}
          </span>

          {beats.length > 0 && (
            <div
              className="flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.03] px-2 py-1"
              title={`本页已触发 ${visibleBeats.length} / ${beats.length} 条板书`}
            >
              {beats.map((beat) => {
                const hit = triggeredSet.has(beat.id)
                const isLatest = beat.id === activeBeatId && isActive
                return (
                  <span
                    key={`slot-${beat.id}`}
                    className={`h-1.5 w-1.5 rounded-full transition-all duration-300 ${
                      isLatest
                        ? 'scale-125 bg-[#f3c969] ring-2 ring-[#f3c969]/35'
                        : hit
                          ? 'bg-[#f3c969]/85'
                          : 'bg-white/15'
                    }`}
                  />
                )
              })}
              <span className="ml-1 text-[10px] tabular-nums text-slate-300">
                {visibleBeats.length}/{beats.length}
              </span>
            </div>
          )}
        </div>
      </div>

      <div
        ref={boardScrollRef}
        className="dark-scroll min-h-[220px] max-h-[clamp(240px,38vh,420px)] overflow-y-auto bg-[#0f1114] p-4 sm:p-5 lg:p-6"
      >
        {visibleBeats.length === 0 ? (
          <div className="flex min-h-[188px] flex-col items-center justify-center text-center">
            <span className="relative flex h-3 w-3 items-center justify-center">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#f3c969]/45" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-[#f3c969]/85" />
            </span>
            <p className="mt-3 text-sm font-medium text-slate-300">
              黑板已擦净，听到关键词即刻落笔书写…
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {beats.length > 0
                ? `本节共备有 ${beats.length} 处核心板书要点，随李老师讲解实时浮现`
                : '开始上课后，核心结论、公式与代码将逐条生长'}
            </p>
          </div>
        ) : (
          <div className="grid gap-3.5 sm:grid-cols-2">
            {visibleBeats.map((beat, index) => {
              const meta = BEAT_KIND_META[beat.kind] ?? BEAT_KIND_META.concept
              const isCurrent = beat.id === activeBeatId && isActive
              const hitKeyword = triggeredKeywordMap[beat.id]
              const safeHtml = sanitizeBoardItemHtml(beat.board_html || beat.board)

              return (
                <div
                  key={`chalk-${segmentIndex}-${beat.id}`}
                  className={`rounded-2xl border border-l-4 ${meta.border} p-4 transition-all duration-300 ${
                    isCurrent
                      ? 'chalk-beat-active border-[#f3c969]/40 bg-white/[0.065]'
                      : `chalk-beat-in border-white/10 ${meta.cardBg}`
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${meta.badge}`}
                      >
                        {isCurrent ? (
                          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
                        ) : (
                          <span className="font-mono text-[10px] leading-none opacity-85">
                            {meta.prefix}
                          </span>
                        )}
                        {meta.label}
                      </span>
                      {hitKeyword && (
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] ${
                            isCurrent
                              ? 'border-[#f3c969]/35 bg-[#f3c969]/12 text-[#fde68a]'
                              : 'border-white/10 bg-white/[0.04] text-slate-400'
                          }`}
                        >
                          命中「{hitKeyword}」
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] tabular-nums text-slate-500">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                  </div>

                  <div
                    className={`chalk-board-html mt-2.5 break-words text-base font-medium leading-relaxed text-slate-100 lg:text-[17px] ${
                      meta.mono
                        ? 'font-mono code-no-ligatures tracking-tight text-sky-50'
                        : ''
                    }`}
                    dangerouslySetInnerHTML={{ __html: safeHtml }}
                  />
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
