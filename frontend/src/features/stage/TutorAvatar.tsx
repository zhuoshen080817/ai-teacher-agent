import { memo, useEffect, useRef, useState } from 'react'
import { Icon } from '../../components/ui'
import { audioBus } from '../../lib/audioBus'
import {
  SafeAudioLevelProbe,
  TutorAvatarStateMachine,
  type TutorAvatarFrame,
} from '../../lib/tutorAvatarEngine'
import { CHIBI_TEACHER_COLORS } from '../../lib/classroomPalette'

export interface TutorAvatarProps {
  /** 舞台是否处于授课/活跃态（配合 audioBus 实时状态展示讲课标识） */
  isStageActive?: boolean
  /** 测验浮层遮挡时自动让位 */
  hidden?: boolean
}

const FRAME_SOURCES: Record<
  TutorAvatarFrame,
  { webp: string; png: string; alt: string }
> = {
  idle: {
    webp: '/tutor/tutor_idle.webp',
    png: '/tutor/tutor_idle.png',
    alt: '李老师正在专注倾听',
  },
  speak: {
    webp: '/tutor/tutor_speak.webp',
    png: '/tutor/tutor_speak.png',
    alt: '李老师正在生动讲课',
  },
  blink: {
    webp: '/tutor/tutor_blink.webp',
    png: '/tutor/tutor_blink.png',
    alt: '李老师自然眨眼',
  },
}

/** 缺图/断网兜底写实风格矢量头像占位，确保绝不出现破图图标。 */
function TutorFallbackPortrait() {
  const c = CHIBI_TEACHER_COLORS
  return (
    <svg
      viewBox="0 0 120 150"
      className="h-full w-full"
      role="img"
      aria-label="李老师课堂形象"
    >
      <rect width="120" height="150" fill={c.hairDark} fillOpacity="0.22" />
      <path
        d="M32 42 C24 62 24 98 30 122 L90 122 C96 98 96 62 88 42 C78 22 42 22 32 42 Z"
        fill={c.hairDark}
      />
      <path
        d="M28 150 C31 118 45 108 60 108 C75 108 89 118 92 150 Z"
        fill={c.shirtWhite}
      />
      <path
        d="M49 109 L60 126 L71 109"
        fill="none"
        stroke={c.collarLine}
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <ellipse cx="60" cy="68" rx="22" ry="26" fill={c.skinBase} />
      <path
        d="M37 64 C38 42 48 34 62 34 C76 34 83 45 83 64 C76 52 68 48 60 47 C50 47 43 53 37 64 Z"
        fill={c.hairDark}
      />
      <circle cx="51" cy="69" r="2.6" fill={c.eyeInk} />
      <circle cx="69" cy="69" r="2.6" fill={c.eyeInk} />
      <circle
        cx="51"
        cy="69"
        r="8.5"
        fill={c.glassesTint}
        stroke={c.glassesGold}
        strokeWidth="1.6"
      />
      <circle
        cx="69"
        cy="69"
        r="8.5"
        fill={c.glassesTint}
        stroke={c.glassesGold}
        strokeWidth="1.6"
      />
      <line
        x1="59.5"
        y1="69"
        x2="60.5"
        y2="69"
        stroke={c.glassesGold}
        strokeWidth="1.6"
      />
      <path
        d="M54 81 Q60 85 66 81"
        fill="none"
        stroke={c.lipWarm}
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  )
}

function TutorAvatar({
  isStageActive = false,
  hidden = false,
}: TutorAvatarProps) {
  const [collapsed, setCollapsed] = useState(false)
  const [isSpeakingUi, setIsSpeakingUi] = useState(false)
  const [srcStage, setSrcStage] = useState<
    Record<TutorAvatarFrame, 'webp' | 'png' | 'broken'>
  >({
    idle: 'webp',
    speak: 'webp',
    blink: 'webp',
  })

  const rootAttrRef = useRef<HTMLDivElement>(null)
  const rigRef = useRef<HTMLDivElement>(null)
  const idleRef = useRef<HTMLImageElement>(null)
  const speakRef = useRef<HTMLImageElement>(null)
  const blinkRef = useRef<HTMLImageElement>(null)
  const collapsedThumbRef = useRef<HTMLImageElement>(null)

  const handleImgError = (frame: TutorAvatarFrame) => {
    setSrcStage((prev) => {
      const current = prev[frame]
      if (current === 'webp') return { ...prev, [frame]: 'png' }
      if (current === 'png') return { ...prev, [frame]: 'broken' }
      return prev
    })
  }

  const allBroken =
    srcStage.idle === 'broken' &&
    srcStage.speak === 'broken' &&
    srcStage.blink === 'broken'

  // 订阅 audioBus 并以 60fps rAF 直接更新三层叠图 opacity 与呼吸微动（零高频 React 重渲染）
  useEffect(() => {
    if (hidden) return
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

    const machine = new TutorAvatarStateMachine(performance.now())
    const levelProbe = new SafeAudioLevelProbe()
    const loop = {
      speaking: false,
      speed: 1,
      lastUiSpeaking: false,
      lastReportedFrame: 'idle' as TutorAvatarFrame,
      rafId: 0,
    }

    const unsubscribe = audioBus.subscribeProgress((payload) => {
      const nextSpeaking =
        payload.speaking &&
        (payload.channel === 'teacher' || payload.channel === 'companion')
      loop.speaking = nextSpeaking
      loop.speed = payload.speed || 1
      if (nextSpeaking !== loop.lastUiSpeaking) {
        loop.lastUiSpeaking = nextSpeaking
        setIsSpeakingUi(nextSpeaking)
      }
    })

    const applyFrameDom = (
      frame: TutorAvatarFrame,
      nowMs: number,
      level: number,
    ) => {
      const idleEl = idleRef.current
      const speakEl = speakRef.current
      const blinkEl = blinkRef.current
      if (idleEl) idleEl.style.opacity = frame === 'idle' ? '1' : '0'
      if (speakEl) speakEl.style.opacity = frame === 'speak' ? '1' : '0'
      if (blinkEl) blinkEl.style.opacity = frame === 'blink' ? '1' : '0'

      if (frame !== loop.lastReportedFrame) {
        loop.lastReportedFrame = frame
        rootAttrRef.current?.setAttribute('data-tutor-frame', frame)
      }

      const rigEl = rigRef.current
      if (rigEl) {
        if (reduced) {
          rigEl.style.transform = 'none'
        } else {
          const t = nowMs * 0.001
          const breathY = Math.sin(t * 1.35) * 1.1
          const breathScale = 1 + Math.sin(t * 1.35) * 0.004
          const speakLift = loop.speaking ? -level * 1.2 : 0
          const nodDeg = loop.speaking ? Math.sin(t * 2.15 * loop.speed) * 0.65 : 0
          rigEl.style.transform = `translate3d(0, ${(breathY + speakLift).toFixed(2)}px, 0) scale(${breathScale.toFixed(4)}) rotate(${nodDeg.toFixed(2)}deg)`
        }
      }
    }

    const tick = (nowMs: number) => {
      const rawLevel = loop.speaking
        ? levelProbe.sample(audioBus.getActiveAudioElement())
        : 0
      const out = machine.step({
        nowMs,
        speaking: loop.speaking,
        rawLevel,
        speed: loop.speed,
        reducedMotion: Boolean(reduced),
      })
      applyFrameDom(out.frame, nowMs, out.effectiveLevel)
      loop.rafId = window.requestAnimationFrame(tick)
    }

    loop.rafId = window.requestAnimationFrame(tick)

    return () => {
      unsubscribe()
      if (loop.rafId) window.cancelAnimationFrame(loop.rafId)
    }
  }, [hidden, collapsed])

  if (hidden) return null

  if (collapsed) {
    const thumbSrc =
      srcStage.idle === 'webp'
        ? FRAME_SOURCES.idle.webp
        : srcStage.idle === 'png'
          ? FRAME_SOURCES.idle.png
          : null

    return (
      <div
        ref={rootAttrRef}
        data-tutor-avatar="collapsed"
        data-tutor-frame="idle"
        className="pointer-events-auto absolute right-2.5 bottom-2.5 z-dock lg:right-3.5 lg:bottom-3.5"
      >
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-label="展开老师讲课小窗"
          title="展开李老师小窗"
          className={`tutor-avatar-card relative flex h-touch w-touch cursor-pointer items-center justify-center overflow-hidden rounded-full transition-transform duration-150 hover:scale-105 active:scale-95 ${
            isSpeakingUi ? 'tutor-avatar-card-speaking' : ''
          }`}
        >
          {thumbSrc ? (
            <img
              ref={collapsedThumbRef}
              src={thumbSrc}
              alt="李老师头像"
              onError={() => handleImgError('idle')}
              className="h-full w-full object-cover object-top"
            />
          ) : (
            <TutorFallbackPortrait />
          )}
          <span
            aria-hidden="true"
            className={`absolute right-0.5 bottom-0.5 h-2.5 w-2.5 rounded-full border border-chalkboard-well ${
              isSpeakingUi ? 'bg-chalk-gold' : 'bg-chalk-mint'
            }`}
          />
        </button>
      </div>
    )
  }

  const getImgSrc = (frame: TutorAvatarFrame) => {
    const stage = srcStage[frame]
    if (stage === 'webp') return FRAME_SOURCES[frame].webp
    if (stage === 'png') return FRAME_SOURCES[frame].png
    return null
  }

  return (
    <aside
      ref={rootAttrRef}
      aria-label="李老师实时讲课小窗"
      data-tutor-avatar="expanded"
      data-tutor-frame="idle"
      data-tutor-speaking={isSpeakingUi ? 'true' : 'false'}
      className="pointer-events-auto absolute right-2 bottom-2 z-dock select-none lg:right-3.5 lg:bottom-3.5"
    >
      <div
        className={`tutor-avatar-card relative w-22 overflow-hidden rounded-md transition-colors duration-200 lg:w-36 ${
          isSpeakingUi ? 'tutor-avatar-card-speaking' : ''
        }`}
      >
        {/* 收起按钮：严格 >= 44×44px 触控热区，单手可一键收起不遮挡板书 */}
        <button
          type="button"
          onClick={() => setCollapsed(true)}
          aria-label="收起老师讲课小窗"
          title="收起老师小窗"
          className="absolute top-0 right-0 z-dock flex h-touch w-touch cursor-pointer items-start justify-end p-1.5 text-chalk-white/85 transition-colors hover:text-chalk-gold"
        >
          <span className="flex h-6 w-6 items-center justify-center rounded-full border border-chalk-line bg-chalkboard-well/85">
            <Icon name="chevron-down" className="h-3.5 w-3.5" />
          </span>
        </button>

        {/* 3:4 写实立绘舞台：三帧叠层预加载，切帧零闪烁 */}
        <div className="relative aspect-[4/5] w-full overflow-hidden bg-chalkboard-well">
          <div
            ref={rigRef}
            className="relative h-full w-full will-change-transform"
          >
            {allBroken ? (
              <TutorFallbackPortrait />
            ) : (
              <>
                {getImgSrc('idle') && (
                  <img
                    ref={idleRef}
                    src={getImgSrc('idle')!}
                    alt={FRAME_SOURCES.idle.alt}
                    loading="eager"
                    decoding="async"
                    onError={() => handleImgError('idle')}
                    style={{
                      opacity: 1,
                      objectPosition: '50% 14%',
                      transform: 'scale(1.06)',
                    }}
                    className="pointer-events-none absolute inset-0 h-full w-full object-cover transition-opacity duration-75"
                  />
                )}
                {getImgSrc('speak') && (
                  <img
                    ref={speakRef}
                    src={getImgSrc('speak')!}
                    alt={FRAME_SOURCES.speak.alt}
                    loading="eager"
                    decoding="async"
                    onError={() => handleImgError('speak')}
                    style={{
                      opacity: 0,
                      objectPosition: '50% 14%',
                      transform: 'scale(1.06)',
                    }}
                    className="pointer-events-none absolute inset-0 h-full w-full object-cover transition-opacity duration-75"
                  />
                )}
                {getImgSrc('blink') && (
                  <img
                    ref={blinkRef}
                    src={getImgSrc('blink')!}
                    alt={FRAME_SOURCES.blink.alt}
                    loading="eager"
                    decoding="async"
                    onError={() => handleImgError('blink')}
                    style={{
                      opacity: 0,
                      objectPosition: '50% 14%',
                      transform: 'scale(1.06)',
                    }}
                    className="pointer-events-none absolute inset-0 h-full w-full object-cover"
                  />
                )}
              </>
            )}
          </div>

          {/* 底部自然暗角 + 极简名牌状态条 */}
          <div className="tutor-avatar-vignette pointer-events-none absolute inset-0" />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-1 px-2 py-1.5">
            <span className="flex min-w-0 items-center gap-1.5 truncate text-meta font-medium text-chalk-white">
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  isSpeakingUi
                    ? 'bg-chalk-gold'
                    : isStageActive
                      ? 'bg-chalk-mint'
                      : 'bg-chalk-muted'
                }`}
              />
              <span className="truncate">
                {isSpeakingUi ? '讲课中' : '李老师'}
              </span>
            </span>
          </div>
        </div>
      </div>
    </aside>
  )
}

export default memo(TutorAvatar)
