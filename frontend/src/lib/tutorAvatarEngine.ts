/**
 * 写实御姐老师三帧口型与自然眨眼状态机（纯算法，零 DOM 依赖，可离线单测）。
 *
 * 设计目标：
 * - 3 帧严格互斥（idle / speak / blink），任一时刻有且仅有 1 帧可见；
 * - 采用迟滞阈值（Schmitt trigger）+ 最小/最大张嘴保持时间，避免高频鬼畜抖动；
 * - 每 3–5 秒自然眨眼一次（~130ms），眨眼优先覆盖当前帧后无缝恢复；
 * - 当 WebAudio Analyser 不可用或受限时，自动使用拟真音节包络（含句间换气微停顿）驱动动嘴。
 */

export type TutorAvatarFrame = 'idle' | 'speak' | 'blink'

export interface TutorFrameOpacities {
  idle: 0 | 1
  speak: 0 | 1
  blink: 0 | 1
}

export interface TutorStepInput {
  nowMs: number
  speaking: boolean
  /** 0..1 表示真实 Analyser 振幅；负数（如 -1）表示回退到平滑音节包络 */
  rawLevel: number
  speed?: number
  reducedMotion?: boolean
  /** 可注入确定性随机数 [0, 1)，便于单测覆盖 3–5 秒眨眼区间 */
  rng?: () => number
}

export interface TutorStepOutput {
  frame: TutorAvatarFrame
  opacities: TutorFrameOpacities
  mouthOpen: boolean
  blinking: boolean
  effectiveLevel: number
}

export const TUTOR_AVATAR_CONFIG = {
  openThreshold: 0.28,
  closeThreshold: 0.18,
  minSpeakHoldMs: 115,
  maxSpeakHoldMs: 260,
  minIdleHoldMs: 95,
  blinkMinIntervalMs: 3000,
  blinkMaxIntervalMs: 5000,
  blinkDurationMs: 130,
} as const

function clampNum(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min
  return Math.min(max, Math.max(min, v))
}

/** 严格互斥三帧透明度映射：有且仅有 1 帧为 1。 */
export function getFrameOpacities(frame: TutorAvatarFrame): TutorFrameOpacities {
  return {
    idle: frame === 'idle' ? 1 : 0,
    speak: frame === 'speak' ? 1 : 0,
    blink: frame === 'blink' ? 1 : 0,
  }
}

/**
 * 拟真中文授课音节包络（0..1）：
 * 融合 4.0Hz 主音节律动、1.7Hz 词组轻重音与每 ~2.4s 一次 240ms 自然换气停顿。
 */
export function computeSyntheticSpeechLevel(
  elapsedMs: number,
  speed = 1,
): number {
  const safeSpeed = clampNum(speed, 0.5, 2.0)
  const t = Math.max(0, elapsedMs) * 0.001 * safeSpeed
  const phrasePhase = t % 2.45
  // 句尾换气微停顿，防止一直机械张闭嘴
  if (phrasePhase > 2.2) return 0.06
  const syllable = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * 3.85)
  const cadence = 0.62 + 0.38 * Math.sin(t * Math.PI * 2 * 1.45 + 0.9)
  const micro = 0.85 + 0.15 * Math.cos(t * Math.PI * 2 * 6.1)
  return clampNum(syllable * cadence * micro * 0.92, 0.05, 0.95)
}

export class TutorAvatarStateMachine {
  private mouthOpen = false
  private lastMouthToggleMs = 0
  private speakStartMs = 0
  private wasSpeaking = false
  private blinkEndMs = 0
  private nextBlinkAtMs = 0

  constructor(initialNowMs = 0, rng: () => number = Math.random) {
    this.lastMouthToggleMs = initialNowMs
    this.nextBlinkAtMs = this.scheduleNextBlink(initialNowMs, rng)
  }

  private scheduleNextBlink(nowMs: number, rng: () => number): number {
    const span =
      TUTOR_AVATAR_CONFIG.blinkMaxIntervalMs -
      TUTOR_AVATAR_CONFIG.blinkMinIntervalMs
    const r = clampNum(rng(), 0, 1)
    return nowMs + TUTOR_AVATAR_CONFIG.blinkMinIntervalMs + Math.round(span * r)
  }

  reset(nowMs = 0, rng: () => number = Math.random) {
    this.mouthOpen = false
    this.lastMouthToggleMs = nowMs
    this.speakStartMs = nowMs
    this.wasSpeaking = false
    this.blinkEndMs = 0
    this.nextBlinkAtMs = this.scheduleNextBlink(nowMs, rng)
  }

  step(input: TutorStepInput): TutorStepOutput {
    const nowMs = Number.isFinite(input.nowMs) ? input.nowMs : 0
    const rng = input.rng ?? Math.random
    const speed = clampNum(input.speed ?? 1, 0.5, 2.0)

    if (input.reducedMotion) {
      this.mouthOpen = false
      this.wasSpeaking = Boolean(input.speaking)
      return {
        frame: 'idle',
        opacities: getFrameOpacities('idle'),
        mouthOpen: false,
        blinking: false,
        effectiveLevel: input.speaking ? 0.4 : 0,
      }
    }

    // 1. 自然眨眼调度（每 3–5 秒一次，持续 ~130ms）
    if (this.nextBlinkAtMs <= 0) {
      this.nextBlinkAtMs = this.scheduleNextBlink(nowMs, rng)
    }
    if (nowMs >= this.nextBlinkAtMs && nowMs >= this.blinkEndMs) {
      this.blinkEndMs = nowMs + TUTOR_AVATAR_CONFIG.blinkDurationMs
      this.nextBlinkAtMs = this.scheduleNextBlink(this.blinkEndMs, rng)
    }
    const blinking = nowMs < this.blinkEndMs

    // 2. 口型迟滞与自然节奏状态机
    let effectiveLevel = 0
    if (!input.speaking) {
      if (this.mouthOpen) {
        this.mouthOpen = false
        this.lastMouthToggleMs = nowMs
      }
      this.wasSpeaking = false
    } else {
      if (!this.wasSpeaking) {
        this.wasSpeaking = true
        this.speakStartMs = nowMs
      }
      effectiveLevel =
        Number.isFinite(input.rawLevel) && input.rawLevel >= 0
          ? clampNum(input.rawLevel, 0, 1)
          : computeSyntheticSpeechLevel(nowMs - this.speakStartMs, speed)

      const heldMs = nowMs - this.lastMouthToggleMs
      const maxOpen = TUTOR_AVATAR_CONFIG.maxSpeakHoldMs / clampNum(speed, 0.65, 1.7)
      const minOpen = TUTOR_AVATAR_CONFIG.minSpeakHoldMs / clampNum(speed, 0.75, 1.5)
      const minClose = TUTOR_AVATAR_CONFIG.minIdleHoldMs / clampNum(speed, 0.75, 1.5)

      if (!this.mouthOpen) {
        if (
          effectiveLevel >= TUTOR_AVATAR_CONFIG.openThreshold &&
          heldMs >= minClose
        ) {
          this.mouthOpen = true
          this.lastMouthToggleMs = nowMs
        }
      } else if (
        (effectiveLevel <= TUTOR_AVATAR_CONFIG.closeThreshold &&
          heldMs >= minOpen) ||
        heldMs >= maxOpen
      ) {
        this.mouthOpen = false
        this.lastMouthToggleMs = nowMs
      }
    }

    const frame: TutorAvatarFrame = blinking
      ? 'blink'
      : this.mouthOpen
        ? 'speak'
        : 'idle'

    return {
      frame,
      opacities: getFrameOpacities(frame),
      mouthOpen: this.mouthOpen,
      blinking,
      effectiveLevel,
    }
  }
}

/**
 * 惰性加载的 WebAudio Analyser 振幅探针（仅随 TutorAvatar 懒加载，0 字节进入首屏主包）。
 * 仅在 AudioContext 已处于 running 状态时安全连接，绝不劫持未解锁音频上下文导致静音。
 */
export class SafeAudioLevelProbe {
  private audioCtx: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private bins: Uint8Array<ArrayBuffer> | null = null
  private connectedEl: HTMLAudioElement | null = null

  sample(el: HTMLAudioElement | null): number {
    if (!el || el.paused || el.ended) return -1
    if (this.connectedEl !== el) {
      this.tryAttach(el)
    }
    if (!this.analyser || !this.bins || this.connectedEl !== el) {
      return -1
    }
    try {
      this.analyser.getByteTimeDomainData(this.bins)
      let sumSq = 0
      for (let i = 0; i < this.bins.length; i += 1) {
        const norm = (this.bins[i] - 128) / 128
        sumSq += norm * norm
      }
      const scaled = Math.min(1, Math.sqrt(sumSq / this.bins.length) * 3.8)
      return scaled > 0.02 ? scaled : -1
    } catch {
      return -1
    }
  }

  private tryAttach(el: HTMLAudioElement) {
    if (typeof window === 'undefined') return
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext
    if (!Ctx) return
    try {
      if (!this.audioCtx) {
        this.audioCtx = new Ctx()
      }
      const ctx = this.audioCtx
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => undefined)
      }
      if (ctx.state !== 'running') return
      const source = ctx.createMediaElementSource(el)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 256
      analyser.smoothingTimeConstant = 0.65
      source.connect(analyser)
      analyser.connect(ctx.destination)
      this.analyser = analyser
      this.bins = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount))
      this.connectedEl = el
    } catch {
      this.connectedEl = null
    }
  }
}
