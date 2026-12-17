import { useEffect, useRef } from 'react'
import { COLORS } from '../../styles/tokens'

export interface LevelMeterProps {
  analyser: AnalyserNode | null
  active: boolean
  frozen: boolean
  fallback?: boolean
  externalLevel?: number | null
  className?: string
}

const BAR_WIDTH = 3
const BAR_GAP = 3
const BAR_PITCH = BAR_WIDTH + BAR_GAP
const MIN_BAR_HEIGHT = 2
const NORMAL_SAMPLE_MS = 50
const REDUCED_SAMPLE_MS = 100
const FALLBACK_BARS = [0, 1, 2, 3, 4]

function drawRoundedBar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const radius = Math.min(w / 2, h / 2)
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, radius)
    ctx.fill()
    return
  }
  ctx.fillRect(x, y, w, h)
}

export function LevelMeter({
  analyser,
  active,
  frozen,
  fallback = false,
  externalLevel = null,
  className = '',
}: LevelMeterProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const historyRef = useRef<number[]>([])
  const sizeRef = useRef<{ width: number; height: number }>({
    width: 0,
    height: 0,
  })
  const sampleBufRef = useRef<Float32Array<ArrayBuffer> | null>(null)
  const externalLevelRef = useRef<number | null>(externalLevel)
  const hasExternalSource = typeof externalLevel === 'number'

  useEffect(() => {
    externalLevelRef.current = externalLevel
  }, [externalLevel])

  useEffect(() => {
    if (fallback) return

    const container = containerRef.current
    const canvas = canvasRef.current
    if (!container || !canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const sampleIntervalMs = reducedMotion
      ? REDUCED_SAMPLE_MS
      : NORMAL_SAMPLE_MS

    const syncCanvasSize = () => {
      const rect = container.getBoundingClientRect()
      const cssW = Math.max(0, Math.floor(rect.width))
      const cssH = Math.max(0, Math.floor(rect.height))
      sizeRef.current = { width: cssW, height: cssH }

      const dpr = Math.max(1, window.devicePixelRatio || 1)
      const nextW = Math.max(1, Math.round(cssW * dpr))
      const nextH = Math.max(1, Math.round(cssH * dpr))
      if (canvas.width !== nextW || canvas.height !== nextH) {
        canvas.width = nextW
        canvas.height = nextH
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }

    const drawFrame = () => {
      const { width: cssW, height: cssH } = sizeRef.current
      if (cssW <= 0 || cssH <= 0) return

      ctx.clearRect(0, 0, cssW, cssH)

      const maxBars = Math.max(1, Math.floor(cssW / BAR_PITCH))
      const history = historyRef.current
      const startX = Math.max(
        0,
        Math.floor((cssW - (maxBars * BAR_PITCH - BAR_GAP)) / 2),
      )

      if (history.length === 0) {
        ctx.fillStyle = COLORS.fgDisabled
        ctx.globalAlpha = 0.45
        const y = (cssH - MIN_BAR_HEIGHT) / 2
        for (let i = 0; i < maxBars; i += 1) {
          drawRoundedBar(ctx, startX + i * BAR_PITCH, y, BAR_WIDTH, MIN_BAR_HEIGHT)
        }
        ctx.globalAlpha = 1
        return
      }

      const visibleCount = Math.min(history.length, maxBars)
      const sliceOffset = history.length - visibleCount
      const leftPadBars = maxBars - visibleCount

      if (leftPadBars > 0) {
        ctx.fillStyle = COLORS.fgDisabled
        ctx.globalAlpha = 0.32
        const baseY = (cssH - MIN_BAR_HEIGHT) / 2
        for (let i = 0; i < leftPadBars; i += 1) {
          drawRoundedBar(
            ctx,
            startX + i * BAR_PITCH,
            baseY,
            BAR_WIDTH,
            MIN_BAR_HEIGHT,
          )
        }
      }

      for (let i = 0; i < visibleCount; i += 1) {
        const level = history[sliceOffset + i]
        const barH = Math.max(MIN_BAR_HEIGHT, cssH * level)
        const x = startX + (leftPadBars + i) * BAR_PITCH
        const y = (cssH - barH) / 2
        const isNewest = i === visibleCount - 1

        if (frozen) {
          ctx.fillStyle = COLORS.fgDisabled
          ctx.globalAlpha = 0.7
        } else if (isNewest) {
          ctx.fillStyle = COLORS.accent
          ctx.globalAlpha = 1
        } else {
          ctx.fillStyle = COLORS.fg3
          ctx.globalAlpha = 0.55
        }

        drawRoundedBar(ctx, x, y, BAR_WIDTH, barH)
      }

      ctx.globalAlpha = 1
    }

    const pushSample = () => {
      let normalized: number | null = null
      if (analyser) {
        if (
          !sampleBufRef.current ||
          sampleBufRef.current.length !== analyser.fftSize
        ) {
          sampleBufRef.current = new Float32Array(
            new ArrayBuffer(analyser.fftSize * Float32Array.BYTES_PER_ELEMENT),
          )
        }
        const buf = sampleBufRef.current
        analyser.getFloatTimeDomainData(buf)

        let sumSq = 0
        for (let i = 0; i < buf.length; i += 1) {
          const v = buf[i]
          sumSq += v * v
        }
        const rms = Math.sqrt(sumSq / buf.length)
        const db = rms > 1e-6 ? 20 * Math.log10(rms) : -60
        normalized = Math.max(0, Math.min(1, (db + 60) / 60))
      } else if (typeof externalLevelRef.current === 'number') {
        const raw = externalLevelRef.current
        normalized = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0
      }

      if (normalized === null) return

      const maxBars = Math.max(
        1,
        Math.floor(Math.max(sizeRef.current.width, BAR_PITCH) / BAR_PITCH),
      )
      const history = historyRef.current
      history.push(normalized)
      if (history.length > maxBars) {
        history.splice(0, history.length - maxBars)
      }
    }

    syncCanvasSize()
    drawFrame()

    let resizeObserver: ResizeObserver | null = null
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => {
        syncCanvasSize()
        drawFrame()
      })
      resizeObserver.observe(container)
    }

    const loopState = { rafId: null as number | null, lastSampleAt: 0 }

    const stopLoop = () => {
      if (loopState.rafId !== null) {
        window.cancelAnimationFrame(loopState.rafId)
        loopState.rafId = null
      }
    }

    const hasSignalSource = Boolean(analyser) || hasExternalSource

    const tick = (now: number) => {
      loopState.rafId = null
      if (document.hidden || !active || frozen || !hasSignalSource) {
        drawFrame()
        return
      }
      if (now - loopState.lastSampleAt >= sampleIntervalMs) {
        loopState.lastSampleAt = now
        pushSample()
        drawFrame()
      }
      loopState.rafId = window.requestAnimationFrame(tick)
    }

    const startLoop = () => {
      if (
        loopState.rafId !== null ||
        document.hidden ||
        !active ||
        frozen ||
        !hasSignalSource
      ) {
        drawFrame()
        return
      }
      loopState.rafId = window.requestAnimationFrame(tick)
    }

    const handleVisibility = () => {
      if (document.hidden) {
        stopLoop()
      } else {
        startLoop()
      }
    }

    document.addEventListener('visibilitychange', handleVisibility)
    startLoop()

    return () => {
      stopLoop()
      document.removeEventListener('visibilitychange', handleVisibility)
      resizeObserver?.disconnect()
    }
  }, [analyser, hasExternalSource, active, frozen, fallback])

  if (fallback) {
    return (
      <div
        className={`flex h-18 w-full items-center justify-center gap-2 ${className}`.trim()}
        aria-hidden="true"
      >
        {FALLBACK_BARS.map((idx) => (
          <span
            key={idx}
            className={`voice-wave-bar ${frozen ? 'bg-fg-disabled' : 'bg-accent'}`}
            style={{
              animationDelay: `${idx * 140}ms`,
              animationPlayState: active && !frozen ? 'running' : 'paused',
            }}
          />
        ))}
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      className={`h-18 w-full overflow-hidden ${className}`.trim()}
    >
      <canvas
        ref={canvasRef}
        className="block h-full w-full"
        aria-hidden="true"
      />
    </div>
  )
}
