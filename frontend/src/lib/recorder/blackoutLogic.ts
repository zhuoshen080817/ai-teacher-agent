import type { RecorderState } from './classroomRecorder'

/** 长按解锁黑屏遮罩所需时长（毫秒） */
export const BLACKOUT_UNLOCK_HOLD_MS = 1200

/** OLED 防烧屏位移周期（60 秒） */
export const BLACKOUT_SHIFT_INTERVAL_MS = 60_000

/** OLED 防烧屏单次偏移最小/最大幅度（像素） */
export const BLACKOUT_SHIFT_MIN_PX = 2
export const BLACKOUT_SHIFT_MAX_PX = 6

/** 长按期间允许的手指轻微抖动位移半径（像素），超出视为摩擦/滑屏自动取消 */
export const BLACKOUT_MAX_DRIFT_PX = 28

/** 解锁后防松手合成点击穿透到底层录音按钮的保护窗（毫秒） */
export const BLACKOUT_POST_UNLOCK_GUARD_MS = 350

export interface BurnInOffset {
  x: number
  y: number
}

export interface HoldUnlockSnapshot {
  holding: boolean
  elapsedMs: number
  progress: number
  unlocked: boolean
}

export interface HoldUnlockControllerOptions {
  thresholdMs?: number
  maxDriftPx?: number
  onUnlock?: () => void
}

export interface HoldUnlockController {
  start(pointerId: number, x: number, y: number, nowMs: number): HoldUnlockSnapshot
  move(pointerId: number, x: number, y: number): HoldUnlockSnapshot
  tick(nowMs: number): HoldUnlockSnapshot
  cancel(pointerId?: number): HoldUnlockSnapshot
  getSnapshot(nowMs?: number): HoldUnlockSnapshot
}

/**
 * 只要录音状态不再处于 `recording` 或正在收尾保存，立即自动退出黑屏罩，
 * 绝不将 interrupted / error / paused 异常藏在纯黑遮罩后方。
 */
export function shouldAutoExitBlackout(
  state: RecorderState,
  finishing = false,
): boolean {
  return state !== 'recording' || finishing
}

export function computeUnlockProgress(
  heldMs: number,
  thresholdMs = BLACKOUT_UNLOCK_HOLD_MS,
): number {
  if (!Number.isFinite(heldMs) || heldMs <= 0) return 0
  if (!Number.isFinite(thresholdMs) || thresholdMs <= 0) return 1
  return Math.min(1, heldMs / thresholdMs)
}

export function isUnlockThresholdReached(
  heldMs: number,
  thresholdMs = BLACKOUT_UNLOCK_HOLD_MS,
): boolean {
  return Number.isFinite(heldMs) && heldMs >= thresholdMs
}

/**
 * 生成每 60 秒一次的 OLED 防烧屏随机偏移（坐标绝对值严格处于 2–6px，且保证相对上次移动）。
 */
export function computeBurnInOffset(
  randomFn: () => number = Math.random,
  prev?: BurnInOffset,
): BurnInOffset {
  const span = BLACKOUT_SHIFT_MAX_PX - BLACKOUT_SHIFT_MIN_PX + 1
  const pickAxis = (): number => {
    const r1 = Math.min(0.999999, Math.max(0, randomFn()))
    const r2 = randomFn()
    const mag = BLACKOUT_SHIFT_MIN_PX + Math.floor(r1 * span)
    const sign = r2 < 0.5 ? -1 : 1
    return mag * sign
  }

  let x = pickAxis()
  const y = pickAxis()

  if (prev && prev.x === x && prev.y === y) {
    x = -x
  }

  return { x, y }
}

/**
 * 长按防误触解锁状态机：
 * - 拒绝多指并发干扰；
 * - 超过抖动半径（口袋摩擦/拖动）自动复位；
 * - 未达 1.2s 松手自动清零；
 * - 达标触发一次幂等 onUnlock。
 */
export function createHoldUnlockController(
  options: HoldUnlockControllerOptions = {},
): HoldUnlockController {
  const thresholdMs = options.thresholdMs ?? BLACKOUT_UNLOCK_HOLD_MS
  const maxDriftPx = options.maxDriftPx ?? BLACKOUT_MAX_DRIFT_PX
  const onUnlock = options.onUnlock

  let activePointerId: number | null = null
  let originX = 0
  let originY = 0
  let startedAtMs: number | null = null
  let unlocked = false

  const idleSnapshot = (): HoldUnlockSnapshot => ({
    holding: false,
    elapsedMs: 0,
    progress: unlocked ? 1 : 0,
    unlocked,
  })

  const buildSnapshot = (nowMs: number): HoldUnlockSnapshot => {
    if (unlocked) {
      return {
        holding: false,
        elapsedMs: thresholdMs,
        progress: 1,
        unlocked: true,
      }
    }
    if (activePointerId === null || startedAtMs === null) {
      return idleSnapshot()
    }
    const elapsedMs = Math.max(0, nowMs - startedAtMs)
    const progress = computeUnlockProgress(elapsedMs, thresholdMs)
    return {
      holding: true,
      elapsedMs,
      progress,
      unlocked: false,
    }
  }

  const resetActive = () => {
    activePointerId = null
    startedAtMs = null
  }

  return {
    start(pointerId, x, y, nowMs) {
      if (unlocked) return idleSnapshot()
      if (activePointerId !== null) {
        return buildSnapshot(nowMs)
      }
      activePointerId = pointerId
      originX = x
      originY = y
      startedAtMs = nowMs
      return {
        holding: true,
        elapsedMs: 0,
        progress: 0,
        unlocked: false,
      }
    },

    move(pointerId, x, y) {
      if (unlocked || activePointerId === null || pointerId !== activePointerId) {
        return idleSnapshot()
      }
      const dx = x - originX
      const dy = y - originY
      if (Math.hypot(dx, dy) > maxDriftPx) {
        resetActive()
        return idleSnapshot()
      }
      return {
        holding: true,
        elapsedMs: 0,
        progress: 0,
        unlocked: false,
      }
    },

    tick(nowMs) {
      if (unlocked) {
        return {
          holding: false,
          elapsedMs: thresholdMs,
          progress: 1,
          unlocked: true,
        }
      }
      if (activePointerId === null || startedAtMs === null) {
        return idleSnapshot()
      }
      const elapsedMs = Math.max(0, nowMs - startedAtMs)
      if (isUnlockThresholdReached(elapsedMs, thresholdMs)) {
        unlocked = true
        resetActive()
        onUnlock?.()
        return {
          holding: false,
          elapsedMs,
          progress: 1,
          unlocked: true,
        }
      }
      return {
        holding: true,
        elapsedMs,
        progress: computeUnlockProgress(elapsedMs, thresholdMs),
        unlocked: false,
      }
    },

    cancel(pointerId) {
      if (unlocked) return idleSnapshot()
      if (pointerId !== undefined && activePointerId !== pointerId) {
        return idleSnapshot()
      }
      resetActive()
      return idleSnapshot()
    },

    getSnapshot(nowMs) {
      return buildSnapshot(nowMs ?? startedAtMs ?? 0)
    },
  }
}
