import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'motion/react'
import { audioBus } from '../lib/audioBus'
import { BEAT_KIND_META } from '../lib/boardUtils'
import {
  buildChibiTeacherSvg,
  calcProgressRevealPlan,
  clampChibiPosition,
} from '../lib/dynamicBoardFx'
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

const CHALK_ACCENT_BAR: Record<BeatKind, string> = {
  concept: 'bg-chalk-gold',
  formula: 'bg-chalk-mint',
  code: 'bg-chalk-mint',
  warning: 'bg-chalk-coral',
  step: 'bg-chalk-sky',
}

const CHIBI_SVG_MARKUP = buildChibiTeacherSvg()

function ChalkBoard({
  beats,
  triggeredIds,
  activeBeatId,
  segmentIndex,
  isActive = false,
  fill = false,
  headless = false,
}: ChalkBoardProps) {
  const boardContainerRef = useRef<HTMLDivElement>(null)
  const boardScrollRef = useRef<HTMLDivElement>(null)
  const chibiRef = useRef<HTMLDivElement>(null)
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const userSettledSegRef = useRef<number | null>(null)
  const [progressState, setProgressState] = useState<{
    seg: number
    cap: number | null
  }>({ seg: -1, cap: null })

  const progressBeatCap =
    isActive && progressState.seg === segmentIndex ? progressState.cap : null
  const liveWriting = progressBeatCap !== null

  // 架构红线：板书渲染严禁等待 TTS Promise；存在节拍数据时默认即刻完整展示，语音仅增强当前焦点高亮与同步执笔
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

  // 订阅 audioBus 进度：驱动 Q 版执笔小人在 ChalkBoard 内沿正在讲的要点平滑划动，零 60fps React 重渲染
  useEffect(() => {
    if (!isActive || visibleBeats.length === 0) return
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reduced) return

    const anim = {
      rafId: 0,
      curX: 0,
      curY: 0,
      targetX: 0,
      targetY: 0,
      hasPos: false,
      writingNow: false,
      speedNow: 1,
      lastCap: null as number | null,
    }

    const getParkPos = () => {
      const box = boardContainerRef.current?.getBoundingClientRect()
      const w = box?.width ?? 360
      const h = box?.height ?? 260
      return clampChibiPosition(w - 14, h - 10, { width: w, height: h })
    }

    const tick = (ts: number) => {
      anim.rafId = 0
      const el = chibiRef.current
      if (!el) return
      const dx = anim.targetX - anim.curX
      const dy = anim.targetY - anim.curY
      anim.curX += dx * 0.25
      anim.curY += dy * 0.25
      const done = Math.abs(dx) < 0.45 && Math.abs(dy) < 0.45
      if (done) {
        anim.curX = anim.targetX
        anim.curY = anim.targetY
      }
      const tilt = anim.writingNow ? Math.sin(ts * 0.014 * anim.speedNow) * 2.2 : 0
      el.style.transform = `translate3d(${anim.curX.toFixed(1)}px, ${anim.curY.toFixed(1)}px, 0) rotate(${tilt.toFixed(2)}deg)`
      el.style.opacity = anim.writingNow ? '1' : '0.45'
      if (anim.writingNow || !done) {
        anim.rafId = window.requestAnimationFrame(tick)
      }
    }

    const scheduleMove = (x: number, y: number, writing: boolean, speed: number) => {
      anim.targetX = x
      anim.targetY = y
      anim.writingNow = writing
      anim.speedNow = speed
      if (!anim.hasPos) {
        anim.curX = x
        anim.curY = y
        anim.hasPos = true
      }
      if (!anim.rafId) {
        anim.rafId = window.requestAnimationFrame(tick)
      }
    }

    const park = getParkPos()
    scheduleMove(park.x, park.y, false, 1)

    const unsubscribe = audioBus.subscribeProgress((payload) => {
      const isTeacherSpeaking =
        payload.channel === 'teacher' &&
        payload.speaking &&
        userSettledSegRef.current !== segmentIndex &&
        payload.segmentProgress < 0.995

      if (!isTeacherSpeaking) {
        if (anim.lastCap !== null) {
          anim.lastCap = null
          setProgressState({ seg: segmentIndex, cap: null })
        }
        const p = getParkPos()
        scheduleMove(p.x, p.y, false, 1)
        return
      }

      const plan = calcProgressRevealPlan(
        visibleBeats.length,
        payload.segmentProgress,
        true,
      )
      const nextCap = Math.min(visibleBeats.length, plan.activeUnitIndex + 1)
      if (nextCap !== anim.lastCap) {
        anim.lastCap = nextCap
        setProgressState({ seg: segmentIndex, cap: nextCap })
      }

      const activeBeat = visibleBeats[Math.max(0, plan.activeUnitIndex)]
      const containerRect = boardContainerRef.current?.getBoundingClientRect()
      const cardEl = activeBeat ? cardRefs.current.get(activeBeat.id) : null
      if (containerRect && cardEl) {
        const cardRect = cardEl.getBoundingClientRect()
        const relX =
          cardRect.left -
          containerRect.left +
          16 +
          Math.max(0, cardRect.width - 32) * plan.activeUnitProgress
        const relY =
          cardRect.top -
          containerRect.top +
          Math.min(cardRect.height - 10, Math.max(28, cardRect.height * 0.72))
        const clamped = clampChibiPosition(relX, relY, {
          width: containerRect.width,
          height: containerRect.height,
        })
        scheduleMove(clamped.x, clamped.y, true, payload.speed)
      }
    })

    return () => {
      unsubscribe()
      if (anim.rafId) window.cancelAnimationFrame(anim.rafId)
    }
  }, [isActive, segmentIndex, visibleBeats])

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
  }, [visibleBeats.length, activeBeatId, progressBeatCap])

  const handleSettleAllBeats = () => {
    userSettledSegRef.current = segmentIndex
    setProgressState({ seg: segmentIndex, cap: null })
  }

  return (
    <div
      ref={boardContainerRef}
      className={
        headless
          ? `lecture-board relative ${fill ? 'flex h-full w-full flex-col' : ''}`
          : `classroom-wood-frame lecture-board relative overflow-hidden rounded-md ${
              fill ? 'flex h-full w-full flex-col' : ''
            }`
      }
    >
      {liveWriting && (
        <button
          type="button"
          onClick={handleSettleAllBeats}
          className="absolute top-2.5 right-3 z-dock inline-flex min-h-touch cursor-pointer items-center gap-1.5 rounded-full border border-chalk-gold/45 bg-chalkboard-well/90 px-3 py-1 text-meta font-medium text-chalk-gold shadow-e1 transition-colors duration-150 hover:border-chalk-gold hover:text-chalk-white lg:min-h-0 lg:py-1"
        >
          立即显示全部板书
        </button>
      )}

      <div
        ref={boardScrollRef}
        className={`dark-scroll overflow-x-hidden overflow-y-auto ${
          headless ? 'bg-transparent' : 'classroom-slate-surface'
        } ${
          fill ? 'flex-1 px-4 py-4 lg:px-8 lg:py-6' : 'min-h-60 max-h-105 p-4 lg:p-6'
        }`}
      >
        {visibleBeats.length === 0 ? (
          <div className="flex h-full min-h-50 items-center justify-center text-center">
            <p className="text-ui text-chalk-muted">
              黑板已擦净，听到关键词即刻落笔
            </p>
          </div>
        ) : (
          <div className="grid gap-4 pb-24 sm:grid-cols-2 lg:gap-5 lg:pb-16">
            {visibleBeats.map((beat, index) => {
              const meta = BEAT_KIND_META[beat.kind] ?? BEAT_KIND_META.concept
              const barColor = CHALK_ACCENT_BAR[beat.kind] ?? 'bg-chalk-gold'
              const isCurrent =
                (beat.id === activeBeatId && isActive) ||
                (progressBeatCap !== null && index === progressBeatCap - 1)
              const isPendingByProgress =
                progressBeatCap !== null && index >= progressBeatCap
              const safeHtml = sanitizeBoardItemHtml(beat.board_html || beat.board)

              return (
                <motion.div
                  key={`chalk-${segmentIndex}-${beat.id}`}
                  ref={(node) => {
                    if (node) cardRefs.current.set(beat.id, node)
                    else cardRefs.current.delete(beat.id)
                  }}
                  initial={{
                    opacity: 0,
                    y: 8,
                    clipPath: 'inset(0 100% 0 0)',
                  }}
                  animate={{
                    opacity: isPendingByProgress
                      ? 0.08
                      : hasActiveHighlight
                        ? isCurrent
                          ? 1
                          : 0.78
                        : 1,
                    y: 0,
                    clipPath: isPendingByProgress
                      ? 'inset(0 100% 0 0)'
                      : 'inset(0 0% 0 0)',
                  }}
                  transition={{
                    opacity: SPRINGS.chalk,
                    y: SPRINGS.chalk,
                    clipPath: { duration: 0.42, ease: [0.22, 1, 0.36, 1] },
                  }}
                  className={`relative rounded-sm py-3 pr-3.5 pl-4 transition-colors duration-200 ${
                    isCurrent ? 'chalk-card-active' : 'chalk-card-surface'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`absolute bottom-2.5 left-0 top-2.5 w-0.5 rounded-full transition-opacity duration-200 ${barColor} ${
                      isCurrent ? 'opacity-100' : 'opacity-65'
                    }`}
                  />

                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-meta font-medium ${meta.textClass}`}>
                      {meta.prefix} {meta.label}
                    </span>
                    <span className="text-meta tabular-nums text-chalk-muted/75">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                  </div>

                  <div
                    className={`chalk-board-html mt-2 break-words text-read text-chalk-white ${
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

      {/* Q 版执笔老师小人叠加层（纯 GPU transform 60fps 滑行，绝不阻挡板书交互） */}
      {isActive && visibleBeats.length > 0 && (
        <div
          ref={chibiRef}
          data-chibi-teacher="chalk"
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 z-dock opacity-0"
          dangerouslySetInnerHTML={{ __html: CHIBI_SVG_MARKUP }}
        />
      )}

      {!headless && <div className="classroom-chalk-tray" aria-hidden="true" />}
    </div>
  )
}

export default memo(ChalkBoard)
