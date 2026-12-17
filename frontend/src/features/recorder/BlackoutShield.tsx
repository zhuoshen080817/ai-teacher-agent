import { useCallback, useEffect, useRef, useState } from 'react'
import {
  BLACKOUT_SHIFT_INTERVAL_MS,
  BLACKOUT_UNLOCK_HOLD_MS,
  computeBurnInOffset,
  createHoldUnlockController,
  type BurnInOffset,
  type HoldUnlockController,
} from '../../lib/recorder/blackoutLogic'

export interface BlackoutShieldProps {
  durationText: string
  cachedMbText: string
  wakeLockActive: boolean
  warningMessage?: string | null
  onUnlock(): void
}

const RING_RADIUS = 34
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS
const NUDGE_DURATION_MS = 1800

export function BlackoutShield({
  durationText,
  cachedMbText,
  wakeLockActive,
  warningMessage,
  onUnlock,
}: BlackoutShieldProps) {
  const unlockBtnRef = useRef<HTMLButtonElement | null>(null)
  const onUnlockRef = useRef(onUnlock)
  const controllerRef = useRef<HoldUnlockController | null>(null)
  const rafRef = useRef<number | null>(null)
  const nudgeTimerRef = useRef<number | null>(null)

  const [holding, setHolding] = useState(false)
  const [progress, setProgress] = useState(0)
  const [nudgeText, setNudgeText] = useState<string | null>(null)
  const [burnInOffset, setBurnInOffset] = useState<BurnInOffset>({ x: 0, y: 0 })

  useEffect(() => {
    onUnlockRef.current = onUnlock
  })

  const stopRaf = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }, [])

  const showNudge = useCallback((message: string) => {
    setNudgeText(message)
    if (nudgeTimerRef.current !== null) {
      window.clearTimeout(nudgeTimerRef.current)
    }
    nudgeTimerRef.current = window.setTimeout(() => {
      nudgeTimerRef.current = null
      setNudgeText(null)
    }, NUDGE_DURATION_MS)
  }, [])

  const cancelHold = useCallback(
    (pointerId?: number, notifyShortPress = false) => {
      stopRaf()
      const ctrl = controllerRef.current
      if (!ctrl) return
      const prev = ctrl.getSnapshot(performance.now())
      ctrl.cancel(pointerId)
      setHolding(false)
      setProgress(0)
      if (notifyShortPress && prev.holding && !prev.unlocked) {
        showNudge('请持续长按 1.2 秒解锁')
      }
    },
    [showNudge, stopRaf],
  )

  useEffect(() => {
    const controller = createHoldUnlockController({
      thresholdMs: BLACKOUT_UNLOCK_HOLD_MS,
      onUnlock: () => {
        stopRaf()
        setHolding(false)
        setProgress(1)
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          try {
            navigator.vibrate(15)
          } catch {
            // 忽略不支持震动的环境
          }
        }
        onUnlockRef.current()
      },
    })
    controllerRef.current = controller

    return () => {
      stopRaf()
      controller.cancel()
      controllerRef.current = null
      if (nudgeTimerRef.current !== null) {
        window.clearTimeout(nudgeTimerRef.current)
        nudgeTimerRef.current = null
      }
    }
  }, [stopRaf])

  // 进入黑屏罩自动接管焦点，退出时恢复触发元素焦点
  useEffect(() => {
    const previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    unlockBtnRef.current?.focus({ preventScroll: true })
    return () => {
      if (previousFocus && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true })
      }
    }
  }, [])

  // 每 60 秒随机微偏移 2–6px 防止 OLED 烧屏
  useEffect(() => {
    const timer = window.setInterval(() => {
      setBurnInOffset((prev) => computeBurnInOffset(Math.random, prev))
    }, BLACKOUT_SHIFT_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [])

  // 失焦或切后台时自动复位按住进度，防残留状态
  useEffect(() => {
    const handleCancelExternal = () => {
      cancelHold(undefined, false)
    }
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        cancelHold(undefined, false)
      }
    }
    window.addEventListener('blur', handleCancelExternal)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      window.removeEventListener('blur', handleCancelExternal)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [cancelHold])

  const startHoldLoop = useCallback(() => {
    stopRaf()
    const tick = () => {
      rafRef.current = null
      const ctrl = controllerRef.current
      if (!ctrl) return
      const snap = ctrl.tick(performance.now())
      setProgress(snap.progress)
      if (snap.holding && !snap.unlocked) {
        rafRef.current = window.requestAnimationFrame(tick)
      } else if (!snap.unlocked) {
        setHolding(false)
        setProgress(0)
      }
    }
    rafRef.current = window.requestAnimationFrame(tick)
  }, [stopRaf])

  const handleUnlockPointerDown = (
    event: React.PointerEvent<HTMLButtonElement>,
  ) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()

    const ctrl = controllerRef.current
    if (!ctrl) return

    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // 合成事件或无活动指针时安全忽略
    }

    const snap = ctrl.start(
      event.pointerId,
      event.clientX,
      event.clientY,
      performance.now(),
    )
    if (snap.holding) {
      setHolding(true)
      setProgress(snap.progress)
      setNudgeText(null)
      startHoldLoop()
    }
  }

  const handleUnlockPointerMove = (
    event: React.PointerEvent<HTMLButtonElement>,
  ) => {
    const ctrl = controllerRef.current
    if (!ctrl) return
    const snap = ctrl.move(event.pointerId, event.clientX, event.clientY)
    if (!snap.holding && !snap.unlocked && holding) {
      stopRaf()
      setHolding(false)
      setProgress(0)
      showNudge('滑动已取消，请原地长按 1.2 秒解锁')
    }
  }

  const handleUnlockPointerEnd = (
    event: React.PointerEvent<HTMLButtonElement>,
  ) => {
    event.preventDefault()
    event.stopPropagation()
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
    } catch {
      // 忽略释放异常
    }
    cancelHold(event.pointerId, true)
  }

  const handleBackdropTouch = (event: React.SyntheticEvent) => {
    event.preventDefault()
    event.stopPropagation()
    showNudge('已开启防误触 · 长按下方圆环 1.2 秒解锁')
  }

  const dashOffset = RING_CIRCUMFERENCE * (1 - progress)

  return (
    <div
      data-testid="blackout-shield"
      role="dialog"
      aria-modal="true"
      aria-label="省电黑屏录音模式"
      onPointerDown={handleBackdropTouch}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
      onDoubleClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
      style={{
        WebkitTouchCallout: 'none',
        WebkitUserSelect: 'none',
      }}
      className="fixed inset-0 z-blackout flex flex-col items-center justify-between overflow-hidden bg-blackout px-6 pt-[calc(2.5rem+env(safe-area-inset-top))] pb-[calc(2.75rem+env(safe-area-inset-bottom))] select-none touch-none"
    >
      <div className="h-4 shrink-0" aria-hidden="true" />

      <div
        data-testid="blackout-info"
        style={{
          transform: `translate3d(${burnInOffset.x}px, ${burnInOffset.y}px, 0)`,
        }}
        className="pointer-events-none flex flex-col items-center text-center"
      >
        <div className="inline-flex items-center gap-2">
          <span
            className="inline-block h-2 w-2 rounded-full bg-danger opacity-40"
            aria-hidden="true"
          />
          <span className="text-meta tracking-wide text-fg-3 opacity-40">
            省电黑屏录制中
          </span>
        </div>

        <div
          data-testid="blackout-timer"
          className="mt-4 text-timer font-medium tabular-nums text-fg-2 opacity-35"
        >
          {durationText}
        </div>

        <p
          data-testid="blackout-cache"
          className="mt-2 text-meta tabular-nums text-fg-3 opacity-35"
        >
          本机已缓存 {cachedMbText} MB
          {wakeLockActive ? ' · 防息屏中' : ''}
        </p>

        {warningMessage && (
          <p className="mt-3 max-w-xs text-meta text-accent opacity-45">
            {warningMessage}
          </p>
        )}
      </div>

      <div className="flex flex-col items-center gap-3">
        <button
          ref={unlockBtnRef}
          type="button"
          data-testid="blackout-unlock-btn"
          aria-label="长按 1.2 秒解锁屏幕"
          onPointerDown={handleUnlockPointerDown}
          onPointerMove={handleUnlockPointerMove}
          onPointerUp={handleUnlockPointerEnd}
          onPointerCancel={handleUnlockPointerEnd}
          onLostPointerCapture={() => cancelHold(undefined, false)}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
          }}
          onContextMenu={(event) => {
            event.preventDefault()
            event.stopPropagation()
          }}
          className="relative flex h-20 w-20 cursor-pointer items-center justify-center rounded-full bg-blackout select-none touch-none focus-visible:outline-2 focus-visible:outline-accent"
        >
          <svg
            className="pointer-events-none h-20 w-20 -rotate-90"
            viewBox="0 0 80 80"
            aria-hidden="true"
          >
            <circle
              cx="40"
              cy="40"
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              className={
                holding
                  ? 'text-fg-disabled opacity-55'
                  : nudgeText
                    ? 'text-fg-disabled opacity-50'
                    : 'text-fg-disabled opacity-35'
              }
            />
            <circle
              data-testid="blackout-unlock-ring"
              cx="40"
              cy="40"
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={dashOffset}
              className={
                holding ? 'text-accent opacity-85' : 'text-accent opacity-0'
              }
            />
          </svg>

          <svg
            className={`pointer-events-none absolute h-5 w-5 ${
              holding
                ? 'text-accent opacity-80'
                : nudgeText
                  ? 'text-fg-2 opacity-60'
                  : 'text-fg-3 opacity-40'
            }`}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <rect x="4.5" y="10.5" width="15" height="9.5" rx="2.5" />
            <path strokeLinecap="round" d="M8 10.5V7.75a4 4 0 1 1 8 0v2.75" />
            <circle cx="12" cy="15.25" r="1" fill="currentColor" stroke="none" />
          </svg>
        </button>

        <p
          role="status"
          aria-live="polite"
          className={`min-h-4 text-center text-meta ${
            holding
              ? 'text-accent opacity-75'
              : nudgeText
                ? 'text-fg-2 opacity-60'
                : 'text-fg-3 opacity-35'
          }`}
        >
          {holding ? (
            '继续按住以解锁…'
          ) : nudgeText ? (
            nudgeText
          ) : (
            <>
              长按 1.2 秒解锁
              <span className="hidden lg:inline"> · 或按 Esc</span>
            </>
          )}
        </p>
      </div>
    </div>
  )
}
