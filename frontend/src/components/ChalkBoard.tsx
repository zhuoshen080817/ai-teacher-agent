import { memo, useEffect, useMemo, useRef } from 'react'
import { motion } from 'motion/react'
import { BEAT_KIND_META } from '../lib/boardUtils'
import {
  sanitizeBoardItemHtml,
  type BeatKind,
  type TeachingBeat,
} from '../lib/keywordTrigger'
import { SPRINGS } from '../styles/tokens'

export type { BeatKind, TeachingBeat }

interface ChalkBoardProps {
  beats: TeachingBeat[]
  /** 由关键字触发后已固定在当前黑板上的 beat id 列表 */
  triggeredIds: string[]
  /** 记录每条板书命中的触发词，兼容既有传参 */
  triggeredKeywordMap: Record<string, string>
  /** 最新刚长出来的板书 ID */
  activeBeatId: string | null
  segmentIndex: number
  pptPage?: number | null
  focusLabel?: string
  label?: string
  isActive?: boolean
  fill?: boolean
  headless?: boolean
}

function ChalkBoard({
  beats,
  triggeredIds,
  activeBeatId,
  segmentIndex,
  isActive = false,
  fill = false,
  headless = false,
}: ChalkBoardProps) {
  const boardScrollRef = useRef<HTMLDivElement>(null)

  // 架构红线：板书渲染严禁等待 TTS Promise；存在节拍数据时默认即刻完整展示，语音仅增强当前焦点高亮
  const visibleBeats = useMemo(() => {
    if (beats.length === 0) return []
    if (triggeredIds.length === 0) return beats
    const byId = new Map(beats.map((item) => [item.id, item]))
    const ordered: TeachingBeat[] = []
    const seen = new Set<string>()
    for (const id of triggeredIds) {
      const item = byId.get(id)
      if (item && !seen.has(item.id)) {
        seen.add(item.id)
        ordered.push(item)
      }
    }
    for (const beat of beats) {
      if (!seen.has(beat.id)) {
        seen.add(beat.id)
        ordered.push(beat)
      }
    }
    return ordered
  }, [beats, triggeredIds])

  const hasActiveHighlight = Boolean(isActive && activeBeatId)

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
      className={
        headless
          ? `lecture-board ${fill ? 'flex h-full w-full flex-col' : ''}`
          : `lecture-board overflow-hidden rounded-md border border-line-subtle ${
              fill ? 'flex h-full w-full flex-col' : ''
            }`
      }
    >
      <div
        ref={boardScrollRef}
        className={`dark-scroll overflow-x-hidden overflow-y-auto bg-transparent ${
          fill ? 'flex-1 px-4 py-4 lg:px-8 lg:py-6' : 'min-h-60 max-h-105 p-4 lg:p-6'
        }`}
      >
        {visibleBeats.length === 0 ? (
          <div className="flex h-full min-h-50 items-center justify-center text-center">
            <p className="text-ui text-fg-3">
              黑板已擦净，听到关键词即刻落笔
            </p>
          </div>
        ) : (
          <div className="grid gap-6 sm:grid-cols-2">
            {visibleBeats.map((beat, index) => {
              const meta = BEAT_KIND_META[beat.kind] ?? BEAT_KIND_META.concept
              const isCurrent = beat.id === activeBeatId && isActive
              const safeHtml = sanitizeBoardItemHtml(beat.board_html || beat.board)

              return (
                <motion.div
                  key={`chalk-${segmentIndex}-${beat.id}`}
                  initial={{
                    opacity: 0,
                    y: 8,
                    clipPath: 'inset(0 100% 0 0)',
                  }}
                  animate={{
                    opacity: hasActiveHighlight ? (isCurrent ? 1 : 0.72) : 1,
                    y: 0,
                    clipPath: 'inset(0 0% 0 0)',
                  }}
                  transition={{
                    opacity: SPRINGS.chalk,
                    y: SPRINGS.chalk,
                    clipPath: { duration: 0.42, ease: [0.22, 1, 0.36, 1] },
                  }}
                  className="relative pl-4"
                >
                  {isCurrent && (
                    <motion.span
                      aria-hidden="true"
                      initial={{ scaleY: 0 }}
                      animate={{ scaleY: 1 }}
                      transition={SPRINGS.chalk}
                      className="absolute bottom-0 left-0 top-0 w-0.5 origin-top rounded-full bg-accent"
                    />
                  )}

                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-meta ${meta.textClass}`}>
                      {meta.label}
                    </span>
                    <span className="text-meta tabular-nums text-fg-3">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                  </div>

                  <div
                    className={`chalk-board-html mt-2 break-words text-read text-fg-1 ${
                      meta.mono ? 'font-mono code-no-ligatures' : ''
                    }`}
                    dangerouslySetInnerHTML={{ __html: safeHtml }}
                  />
                </motion.div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

export default memo(ChalkBoard)
