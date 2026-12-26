import { API_BASE_URL } from '../apiBase'
import {
  createRecorderNamedError,
  inferExtFromMimeType,
  isRecorderSupported,
  mapGetUserMediaError,
  pickPreferredBuiltInMicDeviceId,
  pickRecorderFormat,
  requestClassroomStreamWithMeta,
  resolvePreferredBuiltInMicDeviceId,
  type MicRoute,
  type RecorderErrorInfo,
} from './mediaSupport'
import {
  discardNativeRecording,
  getNativeRecorderPlugin,
  mapNativeRecorderError,
  NATIVE_DEFAULT_MIME_TYPE,
  normalizeNativeLevel,
  normalizeNativeMicLabel,
  normalizeNativeMicRoute,
  probeNativeRecorder,
} from './nativeRecorderBridge'

export { pickPreferredBuiltInMicDeviceId, type MicRoute }
import {
  appendChunk,
  createSession,
  getNativeSessionIds,
  listChunks,
  purgeSession,
  updateSession,
  type RecordingSession,
} from './recordingStore'

export const TIMESLICE_MS = 5000
export const AUDIO_BITS_PER_SECOND = 48000
export const HEARTBEAT_MS = 240000
export const SOFT_LIMIT_MS = 90 * 60000
export const HARD_LIMIT_MS = 180 * 60000
export const MIN_FINISH_MS = 3000
export const SILENCE_RMS = 0.008
export const SILENCE_WARN_MS = 60000
/** 切回前台或录制中音轨进入 muted 态后的恢复宽限期（毫秒），超时才判定系统真实中断 */
export const TRACK_MUTED_TIMEOUT_MS = 2500
/** 录音中途拉起系统相册/相机返回后的音轨恢复宽限期（毫秒），防止焦点短暂切换误杀录音 */
export const PICKER_MUTED_GRACE_MS = 6500

const LOW_STORAGE_BYTES = 300 * 1024 * 1024
const TICK_INTERVAL_MS = 250
const METER_SAMPLE_INTERVAL_MS = 100
const CLIP_PEAK_THRESHOLD = 0.99
const CLIP_WINDOW_MS = 2000
const CLIP_RATIO_THRESHOLD = 0.05

export type RecorderState =
  | 'idle'
  | 'requesting'
  | 'recording'
  | 'paused'
  | 'interrupted'
  | 'stopping'
  | 'stopped'
  | 'error'

export type WakeLockState = 'idle' | 'active' | 'unavailable'

export type ForegroundStreamHealth = 'live' | 'muted' | 'interrupted'

export interface TrackHealthLike {
  readyState?: string
  muted?: boolean
}

export interface RecorderHealthLike {
  state?: string
}

/**
 * 评估返回前台时底层录音流是否真实存活：
 * - MediaRecorder 为空 / inactive 或全部音轨已 ended -> interrupted
 * - 存在 live 音轨但全部处于 muted -> muted（进入宽限期，不立即误杀）
 * - 存在 live 且未 muted 音轨且 MediaRecorder 未停 -> live（无缝继续录制）
 */
export function evaluateForegroundStreamHealth(
  recorder: RecorderHealthLike | null | undefined,
  tracks: readonly TrackHealthLike[],
  engineState: RecorderState,
): ForegroundStreamHealth {
  if (!recorder || recorder.state === 'inactive') {
    return 'interrupted'
  }
  if (
    engineState === 'recording' &&
    recorder.state !== 'recording' &&
    recorder.state !== 'paused'
  ) {
    return 'interrupted'
  }
  const liveTracks = tracks.filter((t) => t.readyState === 'live')
  if (liveTracks.length === 0) {
    return 'interrupted'
  }
  if (liveTracks.every((t) => t.muted === true)) {
    return 'muted'
  }
  return 'live'
}

export type WarningCode =
  | 'low-storage'
  | 'quota-exceeded'
  | 'interrupted'
  | 'soft-limit'
  | 'hard-limit'
  | 'silence'
  | 'clipping'

export interface RecorderWarning {
  code: WarningCode
  message: string
}

export interface RecorderSnapshot {
  state: RecorderState
  session: RecordingSession | null
  durationMs: number
  bytes: number
  wakeLockState: WakeLockState
  warning: RecorderWarning | null
  error: RecorderErrorInfo | null
  analyser: AnalyserNode | null
  audioContextUnavailable: boolean
  nativeKeepAlive: boolean
  nativeLevel: number | null
  micRoute: MicRoute
  micLabel: string
}

export interface StartRecordingOptions {
  resumeSession?: RecordingSession | null
}

interface WakeLockSentinelLike {
  released: boolean
  release(): Promise<void>
  addEventListener?(type: string, listener: () => void): void
}

interface NavigatorExtended {
  locks?: {
    request<T>(
      name: string,
      options: { ifAvailable?: boolean },
      callback: (lock: unknown | null) => Promise<T> | T,
    ): Promise<T>
  }
  wakeLock?: {
    request(type: 'screen'): Promise<WakeLockSentinelLike>
  }
}

type AudioContextCtor = typeof AudioContext

const WARNING_PRIORITY: Record<WarningCode, number> = {
  'hard-limit': 6,
  'quota-exceeded': 5,
  interrupted: 4,
  'soft-limit': 3,
  'low-storage': 2,
  clipping: 1,
  silence: 1,
}

function isQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const name = 'name' in error ? String((error as { name?: unknown }).name) : ''
  const code = 'code' in error ? Number((error as { code?: unknown }).code) : 0
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    code === 22 ||
    code === 1014
  )
}

function formatInterruptDuration(ms: number): string {
  const totalSec = Math.round(ms / 1000)
  if (totalSec < 1) return ''
  if (totalSec < 60) return `约 ${totalSec} 秒`
  const minutes = Math.floor(totalSec / 60)
  const seconds = totalSec % 60
  return seconds > 0 ? `约 ${minutes} 分 ${seconds} 秒` : `约 ${minutes} 分钟`
}

export class ClassroomRecorderEngine {
  private state: RecorderState = 'idle'
  private session: RecordingSession | null = null
  private currentSegment = 0
  private chunkIndex = 0
  private accumulatedMs = 0
  private activeSincePerf: number | null = null
  private bytes = 0
  private wakeLockState: WakeLockState = 'idle'
  private warning: RecorderWarning | null = null
  private error: RecorderErrorInfo | null = null
  private audioContextUnavailable = false

  private stream: MediaStream | null = null
  private recorder: MediaRecorder | null = null
  private audioContext: AudioContext | null = null
  private audioSource: MediaStreamAudioSourceNode | null = null
  private analyser: AnalyserNode | null = null
  private meterBuffer: Float32Array<ArrayBuffer> | null = null
  private wakeLock: WakeLockSentinelLike | null = null
  private wakeLockWanted = false
  private lockRelease: (() => void) | null = null
  private opToken = 0

  private writeQueue: Promise<void> = Promise.resolve()
  private tickTimer: number | null = null
  private meterTimer: number | null = null
  private heartbeatTimer: number | null = null
  private mutedCheckTimer: number | null = null
  private listenersAttached = false
  private hiddenAt: number | null = null
  private externalPickerActive = false
  private externalPickerGuardUntil = 0
  private pickerFocusListenerAttached = false
  private softLimitWarned = false
  private hardLimitTriggered = false
  private silentSinceMs: number | null = null
  private clipSamples: Array<{ at: number; clipped: boolean }> = []
  private stopPromise: Promise<RecordingSession | null> | null = null
  private disposed = false

  private nativeMode = false
  private nativeSessionId: string | null = null
  private nativeSessionIds: string[] = []
  private nativeBaseMs = 0
  private nativeBaseBytes = 0
  private nativeLevel: number | null = null
  private nativePollTimer: number | null = null
  private nativePollInFlight = false
  private micRoute: MicRoute = 'default'
  private micLabel = '系统默认麦克风'

  private readonly subscribers = new Set<(snapshot: RecorderSnapshot) => void>()
  private readonly onHardLimitAutoStop?: (session: RecordingSession) => void

  constructor(options?: {
    onHardLimitAutoStop?: (session: RecordingSession) => void
  }) {
    this.onHardLimitAutoStop = options?.onHardLimitAutoStop
  }

  subscribe(listener: (snapshot: RecorderSnapshot) => void): () => void {
    this.subscribers.add(listener)
    listener(this.getSnapshot())
    return () => {
      this.subscribers.delete(listener)
    }
  }

  getSnapshot(): RecorderSnapshot {
    return {
      state: this.state,
      session: this.session,
      durationMs: Math.round(this.getElapsedMs()),
      bytes: this.bytes,
      wakeLockState: this.wakeLockState,
      warning: this.warning,
      error: this.error,
      analyser: this.analyser,
      audioContextUnavailable: this.audioContextUnavailable,
      nativeKeepAlive: this.nativeMode,
      nativeLevel: this.nativeLevel,
      micRoute: this.micRoute,
      micLabel: this.micLabel,
    }
  }

  private emit(): void {
    const snap = this.getSnapshot()
    for (const listener of this.subscribers) {
      try {
        listener(snap)
      } catch {
        // 单个监听异常不得影响录音引擎状态流转
      }
    }
  }

  private getElapsedMs(): number {
    if (this.activeSincePerf === null) return this.accumulatedMs
    return this.accumulatedMs + Math.max(0, performance.now() - this.activeSincePerf)
  }

  private freezeClock(): void {
    if (this.activeSincePerf !== null) {
      this.accumulatedMs += Math.max(0, performance.now() - this.activeSincePerf)
      this.activeSincePerf = null
    }
  }

  private setWarning(code: WarningCode, message: string): void {
    if (
      this.warning &&
      WARNING_PRIORITY[this.warning.code] > WARNING_PRIORITY[code]
    ) {
      return
    }
    this.warning = { code, message }
    this.emit()
  }

  private clearWarning(code: WarningCode): void {
    if (this.warning?.code === code) {
      this.warning = null
      this.emit()
    }
  }

  private async acquireLock(token: number): Promise<boolean> {
    if (this.lockRelease) return true
    const nav = navigator as unknown as NavigatorExtended
    if (!nav.locks || typeof nav.locks.request !== 'function') {
      return true
    }

    return new Promise<boolean>((resolve) => {
      void nav.locks!
        .request(
          'classroom-recorder',
          { ifAvailable: true },
          (lock) => {
            if (!lock) {
              resolve(false)
              return
            }
            if (this.disposed || token !== this.opToken) {
              resolve(false)
              return
            }
            return new Promise<void>((release) => {
              this.lockRelease = release
              resolve(true)
            })
          },
        )
        .catch(() => {
          resolve(true)
        })
    })
  }

  private releaseLock(): void {
    if (this.lockRelease) {
      const release = this.lockRelease
      this.lockRelease = null
      release()
    }
  }

  private async checkMicrophonePermissionDenied(): Promise<boolean> {
    if (
      typeof navigator === 'undefined' ||
      !navigator.permissions ||
      typeof navigator.permissions.query !== 'function'
    ) {
      return false
    }
    try {
      const result = await navigator.permissions.query({
        name: 'microphone' as PermissionName,
      })
      return result.state === 'denied'
    } catch {
      return false
    }
  }

  private async requestWakeLock(): Promise<void> {
    if (
      this.disposed ||
      !this.wakeLockWanted ||
      (this.state !== 'recording' && this.state !== 'paused')
    ) {
      return
    }
    const nav = navigator as unknown as NavigatorExtended
    if (!nav.wakeLock || typeof nav.wakeLock.request !== 'function') {
      this.wakeLockState = 'unavailable'
      this.emit()
      return
    }
    if (this.wakeLock && !this.wakeLock.released) {
      this.wakeLockState = 'active'
      this.emit()
      return
    }
    try {
      const sentinel = await nav.wakeLock.request('screen')
      if (
        this.disposed ||
        !this.wakeLockWanted ||
        (this.state !== 'recording' && this.state !== 'paused')
      ) {
        void sentinel.release().catch(() => {})
        return
      }
      if (
        this.wakeLock &&
        this.wakeLock !== sentinel &&
        !this.wakeLock.released
      ) {
        void this.wakeLock.release().catch(() => {})
      }
      this.wakeLock = sentinel
      this.wakeLockState = 'active'
      sentinel.addEventListener?.('release', () => {
        if (this.wakeLock === sentinel) {
          this.wakeLock = null
          if (
            !this.disposed &&
            this.wakeLockWanted &&
            document.visibilityState === 'visible' &&
            (this.state === 'recording' || this.state === 'paused')
          ) {
            this.wakeLockState = 'unavailable'
            this.emit()
          }
        }
      })
      this.emit()
    } catch {
      this.wakeLock = null
      if (
        !this.disposed &&
        this.wakeLockWanted &&
        (this.state === 'recording' || this.state === 'paused')
      ) {
        this.wakeLockState = 'unavailable'
        this.emit()
      }
    }
  }

  private releaseWakeLock(): void {
    if (this.wakeLock) {
      const sentinel = this.wakeLock
      this.wakeLock = null
      void sentinel.release().catch(() => {})
    }
    if (this.wakeLockState === 'active') {
      this.wakeLockState = 'idle'
    }
  }

  resumeAudioContextIfNeeded(): void {
    if (this.disposed) return
    if (this.audioContext?.state === 'suspended') {
      void this.audioContext.resume().catch(() => {})
    }
  }

  ensureWakeLock(): void {
    if (
      this.disposed ||
      !this.wakeLockWanted ||
      (this.state !== 'recording' && this.state !== 'paused')
    ) {
      return
    }
    if (!this.wakeLock || this.wakeLock.released) {
      void this.requestWakeLock()
    }
  }

  private initAudioAnalyser(stream: MediaStream): void {
    this.closeAudioAnalyser()
    const win = window as Window & { webkitAudioContext?: AudioContextCtor }
    const AudioCtx = window.AudioContext || win.webkitAudioContext
    if (!AudioCtx) {
      this.audioContextUnavailable = true
      return
    }
    try {
      const ctx = new AudioCtx()
      this.audioContext = ctx
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {})
      }
      const source = ctx.createMediaStreamSource(stream)
      this.audioSource = source
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 512
      analyser.smoothingTimeConstant = 0.6
      this.analyser = analyser
      source.connect(analyser)
      this.meterBuffer = new Float32Array(
        new ArrayBuffer(analyser.fftSize * Float32Array.BYTES_PER_ELEMENT),
      )
      this.audioContextUnavailable = false
    } catch {
      this.audioContextUnavailable = true
      this.closeAudioAnalyser()
    }
  }

  private closeAudioAnalyser(): void {
    if (this.audioSource) {
      const source = this.audioSource
      this.audioSource = null
      try {
        source.disconnect()
      } catch {
        // 忽略音频源断开异常
      }
    }
    if (this.analyser) {
      const analyser = this.analyser
      this.analyser = null
      try {
        analyser.disconnect()
      } catch {
        // 忽略分析器断开异常
      }
    }
    this.meterBuffer = null
    if (this.audioContext) {
      const ctx = this.audioContext
      this.audioContext = null
      void ctx.close().catch(() => {})
    }
  }

  private createMediaRecorderInstance(
    stream: MediaStream,
    preferredMimeType: string,
  ): MediaRecorder {
    const options: MediaRecorderOptions = {
      audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
    }
    if (preferredMimeType) {
      options.mimeType = preferredMimeType
    }

    try {
      return new MediaRecorder(stream, options)
    } catch {
      return new MediaRecorder(stream)
    }
  }

  private startTimers(): void {
    this.stopTimers()

    this.tickTimer = window.setInterval(() => {
      if (this.state !== 'recording') return
      const elapsed = this.getElapsedMs()

      if (!this.hardLimitTriggered && elapsed >= HARD_LIMIT_MS) {
        this.hardLimitTriggered = true
        this.setWarning('hard-limit', '已达 3 小时上限，已自动结束并保存')
        void this.stop().then((finishedSession) => {
          if (finishedSession) {
            this.onHardLimitAutoStop?.(finishedSession)
          }
        })
        return
      }

      if (!this.softLimitWarned && elapsed >= SOFT_LIMIT_MS) {
        this.softLimitWarned = true
        this.setWarning(
          'soft-limit',
          '已录制 90 分钟，建议在合适时点完成，避免单次过长',
        )
      }

      this.emit()
    }, TICK_INTERVAL_MS)

    this.meterTimer = window.setInterval(() => {
      if (
        this.state !== 'recording' ||
        !this.analyser ||
        !this.meterBuffer ||
        document.hidden
      ) {
        return
      }

      this.analyser.getFloatTimeDomainData(this.meterBuffer)
      let sumSq = 0
      let peak = 0
      for (let i = 0; i < this.meterBuffer.length; i += 1) {
        const sample = this.meterBuffer[i]
        sumSq += sample * sample
        const abs = Math.abs(sample)
        if (abs > peak) peak = abs
      }
      const rms = Math.sqrt(sumSq / this.meterBuffer.length)
      const now = Date.now()

      if (rms < SILENCE_RMS) {
        if (this.silentSinceMs === null) {
          this.silentSinceMs = now
        } else if (now - this.silentSinceMs >= SILENCE_WARN_MS) {
          this.setWarning(
            'silence',
            '已连续 60 秒几乎没有声音，请检查麦克风是否被遮挡，或手机离讲台太远',
          )
        }
      } else {
        this.silentSinceMs = null
        this.clearWarning('silence')
      }

      this.clipSamples.push({ at: now, clipped: peak >= CLIP_PEAK_THRESHOLD })
      const cutoff = now - CLIP_WINDOW_MS
      while (this.clipSamples.length > 0 && this.clipSamples[0].at < cutoff) {
        this.clipSamples.shift()
      }

      if (this.clipSamples.length >= 10) {
        let clippedCount = 0
        for (const item of this.clipSamples) {
          if (item.clipped) clippedCount += 1
        }
        if (clippedCount / this.clipSamples.length > CLIP_RATIO_THRESHOLD) {
          this.setWarning('clipping', '声音过载，请把手机放远一些')
        } else {
          this.clearWarning('clipping')
        }
      }
    }, METER_SAMPLE_INTERVAL_MS)

    this.heartbeatTimer = window.setInterval(() => {
      if (
        (this.state === 'recording' || this.state === 'paused') &&
        document.visibilityState === 'visible'
      ) {
        void fetch(`${API_BASE_URL}/api/health`, { cache: 'no-store' }).catch(
          () => {},
        )
      }
    }, HEARTBEAT_MS)
  }

  /**
   * 录音中途打开系统相册/相机/文件选择器前调用：
   * - 原生安卓模式下保持 ForegroundService 无中断继续录音；
   * - Web/PWA 模式下先刷盘当前分片，并在返回前台时给予更宽容的音频焦点恢复宽限期，防止误判中断。
   */
  beginExternalPicker(): void {
    if (this.disposed) return
    this.externalPickerActive = true
    this.externalPickerGuardUntil = Date.now() + 60_000
    this.clearMutedGraceCheck()

    if (!this.nativeMode && (this.state === 'recording' || this.state === 'paused')) {
      this.flushCurrentSlice()
    }

    if (typeof window !== 'undefined' && !this.pickerFocusListenerAttached) {
      this.pickerFocusListenerAttached = true
      window.addEventListener('focus', this.handlePickerWindowFocus)
    }
  }

  /** 文件选择器返回（选中文件或取消）后调用，收窄宽限期并立即恢复监控/原生状态同步。 */
  endExternalPicker(): void {
    if (this.disposed) return
    this.detachPickerFocusListener()
    this.externalPickerActive = false
    this.externalPickerGuardUntil = Date.now() + PICKER_MUTED_GRACE_MS

    if (this.nativeMode) {
      void this.syncNativeStatus()
      return
    }
    if (this.state === 'recording') {
      this.resumeAudioContextIfNeeded()
      if (this.wakeLockWanted) {
        void this.requestWakeLock()
      }
    }
  }

  private isInPickerGrace(): boolean {
    return this.externalPickerActive || Date.now() < this.externalPickerGuardUntil
  }

  private readonly handlePickerWindowFocus = (): void => {
    this.detachPickerFocusListener()
    if (this.disposed) return
    if (this.externalPickerActive) {
      this.externalPickerActive = false
      this.externalPickerGuardUntil = Date.now() + PICKER_MUTED_GRACE_MS
    }
    if (this.nativeMode) {
      void this.syncNativeStatus()
    }
  }

  private detachPickerFocusListener(): void {
    if (!this.pickerFocusListenerAttached) return
    this.pickerFocusListenerAttached = false
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', this.handlePickerWindowFocus)
    }
  }

  private clearMutedGraceCheck(): void {
    if (this.mutedCheckTimer !== null) {
      window.clearTimeout(this.mutedCheckTimer)
      this.mutedCheckTimer = null
    }
  }

  private scheduleMutedGraceCheck(timeoutMs?: number): void {
    if (this.disposed || this.mutedCheckTimer !== null) return
    if (this.state !== 'recording' && this.state !== 'paused') return
    if (document.visibilityState === 'hidden') return

    const graceMs =
      timeoutMs ??
      (this.isInPickerGrace() ? PICKER_MUTED_GRACE_MS : TRACK_MUTED_TIMEOUT_MS)

    this.mutedCheckTimer = window.setTimeout(() => {
      this.mutedCheckTimer = null
      if (this.disposed || document.visibilityState === 'hidden') return
      if (this.state !== 'recording' && this.state !== 'paused') return

      const health = evaluateForegroundStreamHealth(
        this.recorder,
        this.stream?.getAudioTracks() ?? [],
        this.state,
      )
      if (health === 'live') {
        this.hiddenAt = null
        this.resumeAudioContextIfNeeded()
        if (this.wakeLockWanted) {
          void this.requestWakeLock()
        }
        return
      }
      this.handleInterruption()
    }, graceMs)
  }

  private stopTimers(): void {
    this.clearMutedGraceCheck()
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer)
      this.tickTimer = null
    }
    if (this.meterTimer !== null) {
      window.clearInterval(this.meterTimer)
      this.meterTimer = null
    }
    if (this.nativePollTimer !== null) {
      window.clearInterval(this.nativePollTimer)
      this.nativePollTimer = null
    }
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private startNativeTimers(): void {
    this.stopTimers()

    this.nativePollTimer = window.setInterval(() => {
      if (this.disposed || !this.nativeMode) return
      if (this.state !== 'recording' && this.state !== 'paused') return
      if (document.visibilityState === 'hidden') return
      void this.syncNativeStatus()
    }, 125)

    this.heartbeatTimer = window.setInterval(() => {
      if (
        (this.state === 'recording' || this.state === 'paused') &&
        document.visibilityState === 'visible'
      ) {
        void fetch(`${API_BASE_URL}/api/health`, { cache: 'no-store' }).catch(
          () => {},
        )
      }
    }, HEARTBEAT_MS)
  }

  private async syncNativeStatus(): Promise<void> {
    if (!this.nativeMode || this.disposed || this.nativePollInFlight) return
    if (this.state !== 'recording' && this.state !== 'paused') return
    const plugin = getNativeRecorderPlugin()
    if (!plugin) return

    this.nativePollInFlight = true
    try {
      const status = await plugin.getStatus()
      if (!this.nativeMode || this.disposed) return
      if (this.state !== 'recording' && this.state !== 'paused') return

      const nativeElapsed = Math.max(0, Number(status.elapsedMs) || 0)
      const nativeBytes = Math.max(0, Number(status.bytesWritten) || 0)
      const totalElapsed = this.nativeBaseMs + nativeElapsed
      const totalBytes = this.nativeBaseBytes + nativeBytes

      this.accumulatedMs = totalElapsed
      this.activeSincePerf =
        status.state === 'recording' ? performance.now() : null
      this.bytes = totalBytes
      this.nativeLevel =
        status.state === 'recording' ? normalizeNativeLevel(status.level) : 0
      if (typeof status.micRoute === 'string') {
        const route = normalizeNativeMicRoute(status.micRoute)
        this.micRoute = route
        this.micLabel = normalizeNativeMicLabel(status.micLabel, route)
      } else if (
        typeof status.micLabel === 'string' &&
        status.micLabel.trim().length > 0
      ) {
        this.micLabel = status.micLabel.trim()
      }

      if (this.session) {
        this.session = {
          ...this.session,
          durationMs: Math.round(totalElapsed),
          bytes: totalBytes,
          updatedAt: Date.now(),
        }
      }

      if (status.state === 'error') {
        this.stopTimers()
        this.detachLifecycleListeners()
        this.releaseLock()
        this.nativeLevel = 0
        this.state = 'error'
        this.error = mapNativeRecorderError({
          code: status.errorCode,
          message: status.errorMessage,
        })
        this.emit()
        return
      }

      if (this.state === 'recording') {
        if (!this.hardLimitTriggered && totalElapsed >= HARD_LIMIT_MS) {
          this.hardLimitTriggered = true
          this.setWarning('hard-limit', '已达 3 小时上限，已自动结束并保存')
          void this.stop().then((finishedSession) => {
            if (finishedSession) {
              this.onHardLimitAutoStop?.(finishedSession)
            }
          })
          return
        }
        if (!this.softLimitWarned && totalElapsed >= SOFT_LIMIT_MS) {
          this.softLimitWarned = true
          this.setWarning(
            'soft-limit',
            '已录制 90 分钟，建议在合适时点完成，避免单次过长',
          )
        }
      }

      this.emit()
    } catch {
      // 单次状态轮询异常不中断原生后台保活录音
    } finally {
      this.nativePollInFlight = false
    }
  }

  private async startNativeRecording(
    token: number,
    resumeTarget: RecordingSession | null,
  ): Promise<void> {
    const isStale = () => token !== this.opToken || this.disposed
    const plugin = getNativeRecorderPlugin()
    if (!plugin) {
      throw new Error('原生录音插件不可用')
    }

    const locked = await this.acquireLock(token)
    if (isStale()) {
      this.releaseLock()
      return
    }
    if (!locked) {
      throw createRecorderNamedError(
        'RecorderLockError',
        '另一个页面正在录音，请先结束那边的录音',
      )
    }

    const started = await plugin.startRecording()
    if (isStale()) {
      void discardNativeRecording(started.sessionId)
      this.releaseLock()
      return
    }

    const priorIds = resumeTarget ? getNativeSessionIds(resumeTarget) : []
    this.nativeMode = true
    this.nativeSessionId = started.sessionId
    this.nativeSessionIds = [...priorIds, started.sessionId]
    this.nativeBaseMs = resumeTarget ? resumeTarget.durationMs : 0
    this.nativeBaseBytes = resumeTarget ? resumeTarget.bytes : 0
    this.accumulatedMs = this.nativeBaseMs
    this.bytes = this.nativeBaseBytes
    this.activeSincePerf = performance.now()
    this.nativeLevel = 0
    const resolvedRoute = normalizeNativeMicRoute(started.micRoute)
    this.micRoute = resolvedRoute
    this.micLabel = normalizeNativeMicLabel(started.micLabel, resolvedRoute)
    this.audioContextUnavailable = false
    this.wakeLockState = 'active'
    this.softLimitWarned = this.accumulatedMs >= SOFT_LIMIT_MS
    this.hardLimitTriggered = false

    const now = started.createdAt ?? Date.now()
    const mimeType = started.mimeType || NATIVE_DEFAULT_MIME_TYPE
    let session: RecordingSession = {
      id: resumeTarget?.id ?? started.sessionId,
      createdAt: resumeTarget?.createdAt ?? now,
      updatedAt: now,
      status: 'recording',
      mimeType,
      ext: 'm4a',
      segmentCount: this.nativeSessionIds.length,
      durationMs: this.nativeBaseMs,
      bytes: this.nativeBaseBytes,
      taskId: null,
      uploadedAt: null,
      source: 'native',
      nativeSessionIds: [...this.nativeSessionIds],
      fileName: started.fileName,
    }

    try {
      if (resumeTarget) {
        const updated = await updateSession(resumeTarget.id, {
          status: 'recording',
          segmentCount: this.nativeSessionIds.length,
          source: 'native',
          nativeSessionIds: [...this.nativeSessionIds],
          fileName: started.fileName,
        })
        if (updated) {
          session = updated
        } else {
          session = await createSession({
            id: session.id,
            mimeType,
            ext: 'm4a',
            createdAt: session.createdAt,
            source: 'native',
            nativeSessionIds: [...this.nativeSessionIds],
            fileName: started.fileName,
          })
        }
      } else {
        session = await createSession({
          id: started.sessionId,
          mimeType,
          ext: 'm4a',
          createdAt: now,
          source: 'native',
          nativeSessionIds: [started.sessionId],
          fileName: started.fileName,
        })
      }
    } catch {
      // IndexedDB 不可用时仍继续原生落盘录音
    }

    if (isStale()) {
      void discardNativeRecording(started.sessionId)
      this.releaseLock()
      return
    }

    this.session = session
    this.state = 'recording'
    this.attachLifecycleListeners()
    this.startNativeTimers()
    this.emit()
    void this.syncNativeStatus()
  }

  private readonly handleVisibilityChange = (): void => {
    if (this.disposed) return
    if (this.nativeMode) {
      if (document.visibilityState === 'visible') {
        void this.syncNativeStatus()
      }
      return
    }
    if (document.visibilityState === 'hidden') {
      this.hiddenAt = Date.now()
      // 后台期间不因临时 muted 提前误杀，等切回前台后再给予恢复宽限期
      this.clearMutedGraceCheck()
      this.flushCurrentSlice()
      return
    }

    if (document.visibilityState === 'visible' && this.externalPickerActive) {
      this.externalPickerActive = false
      this.externalPickerGuardUntil = Date.now() + PICKER_MUTED_GRACE_MS
    }

    if (this.state === 'recording' || this.state === 'paused') {
      const tracks = this.stream?.getAudioTracks() ?? []
      const health = evaluateForegroundStreamHealth(
        this.recorder,
        tracks,
        this.state,
      )

      if (health === 'interrupted') {
        this.clearMutedGraceCheck()
        this.handleInterruption()
        return
      }

      if (this.state === 'recording' && this.recorder?.state === 'paused') {
        try {
          this.recorder.resume()
        } catch {
          this.clearMutedGraceCheck()
          this.handleInterruption()
          return
        }
      }

      this.resumeAudioContextIfNeeded()
      if (this.wakeLockWanted) {
        void this.requestWakeLock()
      }

      if (health === 'muted') {
        this.scheduleMutedGraceCheck()
        return
      }

      this.clearMutedGraceCheck()
    }
    this.hiddenAt = null
  }

  private readonly handlePageHide = (): void => {
    if (this.disposed || this.nativeMode) return
    this.hiddenAt = this.hiddenAt ?? Date.now()
    this.flushCurrentSlice()
  }

  private flushCurrentSlice(): void {
    if (this.disposed) return
    if (
      this.state === 'recording' &&
      this.recorder &&
      this.recorder.state === 'recording'
    ) {
      try {
        this.recorder.requestData()
      } catch {
        // 某些浏览器在刚启动瞬间 requestData 可能抛错，忽略
      }
    }
    if (this.session) {
      const sessionId = this.session.id
      const elapsed = Math.round(this.getElapsedMs())
      this.writeQueue = this.writeQueue.then(async () => {
        try {
          const updated = await updateSession(sessionId, {
            durationMs: elapsed,
          })
          if (updated && this.session?.id === sessionId) {
            this.session = updated
          }
        } catch {
          // 页面即将切后台时忽略持久化异常
        }
      })
    }
  }

  private attachLifecycleListeners(): void {
    if (this.listenersAttached) return
    this.listenersAttached = true
    document.addEventListener('visibilitychange', this.handleVisibilityChange)
    window.addEventListener('pagehide', this.handlePageHide)
  }

  private detachLifecycleListeners(): void {
    this.detachPickerFocusListener()
    this.externalPickerActive = false
    this.externalPickerGuardUntil = 0
    if (!this.listenersAttached) return
    this.listenersAttached = false
    document.removeEventListener('visibilitychange', this.handleVisibilityChange)
    window.removeEventListener('pagehide', this.handlePageHide)
  }

  private stopMediaStream(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.onended = null
        track.onmute = null
        track.onunmute = null
        try {
          track.stop()
        } catch {
          // 忽略已停止轨道的异常
        }
      }
      this.stream = null
    }
  }

  private handleInterruption(): void {
    if (
      this.state === 'interrupted' ||
      this.state === 'stopping' ||
      this.state === 'stopped' ||
      this.state === 'idle'
    ) {
      return
    }

    this.freezeClock()
    this.wakeLockWanted = false
    const interruptedMs =
      this.hiddenAt !== null ? Math.max(0, Date.now() - this.hiddenAt) : 0
    this.hiddenAt = null

    const oldRecorder = this.recorder
    this.recorder = null
    if (oldRecorder) {
      oldRecorder.onerror = null
      if (oldRecorder.state !== 'inactive') {
        oldRecorder.onstop = () => {
          oldRecorder.ondataavailable = null
          oldRecorder.onstop = null
        }
        try {
          oldRecorder.requestData()
        } catch {
          // 忽略中断态 requestData 异常
        }
        try {
          oldRecorder.stop()
        } catch {
          oldRecorder.ondataavailable = null
          oldRecorder.onstop = null
        }
      } else {
        oldRecorder.ondataavailable = null
        oldRecorder.onstop = null
      }
    }
    this.stopMediaStream()
    this.closeAudioAnalyser()
    this.releaseWakeLock()
    this.stopTimers()

    const durLabel = formatInterruptDuration(interruptedMs)
    const message = this.isInPickerGrace()
      ? '打开相册或相机时系统暂停了麦克风，前面录音已安全保存，点「继续录制」接着录'
      : durLabel
        ? `录音在后台被系统中断${durLabel}，点「继续录制」接着录`
        : '录音在后台被系统中断，点「继续录制」接着录'

    this.state = 'interrupted'
    this.warning = { code: 'interrupted', message }

    if (this.session) {
      const sessionId = this.session.id
      const nextSegmentCount = Math.max(
        this.session.segmentCount,
        this.currentSegment + 1,
      )
      const elapsed = Math.round(this.accumulatedMs)
      this.writeQueue = this.writeQueue.then(async () => {
        try {
          const updated = await updateSession(sessionId, {
            status: 'paused',
            durationMs: elapsed,
            segmentCount: nextSegmentCount,
          })
          if (updated && this.session?.id === sessionId) {
            this.session = updated
            this.emit()
          }
        } catch {
          // 忽略中断回写异常
        }
      })
    }

    this.emit()
  }

  private checkStorageQuota(): void {
    if (typeof navigator === 'undefined' || !navigator.storage) return
    if (typeof navigator.storage.persist === 'function') {
      void navigator.storage.persist().catch(() => {})
    }
    if (typeof navigator.storage.estimate === 'function') {
      void navigator.storage
        .estimate()
        .then((estimate) => {
          if (
            typeof estimate.quota === 'number' &&
            typeof estimate.usage === 'number' &&
            estimate.quota > 0 &&
            estimate.quota - estimate.usage < LOW_STORAGE_BYTES
          ) {
            this.setWarning(
              'low-storage',
              '本机剩余空间较少，建议录完尽快生成课程',
            )
          }
        })
        .catch(() => {})
    }
  }

  private cleanupStaleStart(localStream: MediaStream | null): void {
    if (localStream) {
      for (const track of localStream.getTracks()) {
        track.onended = null
        track.onmute = null
        track.onunmute = null
        if (track.readyState !== 'ended') {
          try {
            track.stop()
          } catch {
            // 忽略停止异常
          }
        }
      }
      if (this.stream === localStream) {
        this.stream = null
      }
    }
    if (
      this.disposed ||
      this.state === 'idle' ||
      this.state === 'stopped' ||
      this.state === 'error'
    ) {
      this.stopMediaStream()
      this.closeAudioAnalyser()
      this.wakeLockWanted = false
      this.releaseWakeLock()
      this.releaseLock()
    }
  }

  async start(options: StartRecordingOptions = {}): Promise<void> {
    if (this.disposed) return
    if (this.state === 'requesting' || this.state === 'recording') return

    const token = ++this.opToken
    const isStale = () => token !== this.opToken || this.disposed
    let localStream: MediaStream | null = null

    const resumeTarget = options.resumeSession ?? this.session
    this.error = null
    this.warning =
      this.warning?.code === 'interrupted' ? null : this.warning
    this.state = 'requesting'
    this.emit()

    try {
      const nativeInfo = await probeNativeRecorder()
      if (isStale()) {
        this.cleanupStaleStart(localStream)
        return
      }
      if (
        nativeInfo.available &&
        (!resumeTarget || resumeTarget.source === 'native')
      ) {
        try {
          await this.startNativeRecording(token, resumeTarget)
          return
        } catch (nativeErr) {
          if (isStale()) {
            this.cleanupStaleStart(null)
            return
          }
          this.nativeMode = false
          this.nativeSessionId = null
          this.nativeLevel = null
          this.micRoute = 'default'
          this.micLabel = '系统默认麦克风'
          this.stopTimers()
          this.detachLifecycleListeners()
          this.releaseLock()
          this.error =
            nativeErr instanceof Error &&
            nativeErr.name === 'RecorderLockError'
              ? mapGetUserMediaError(nativeErr)
              : mapNativeRecorderError(nativeErr)
          this.state = 'error'
          this.emit()
          return
        }
      }

      if (!isRecorderSupported()) {
        if (
          typeof navigator === 'undefined' ||
          !navigator.mediaDevices?.getUserMedia
        ) {
          throw createRecorderNamedError(
            'InsecureContextError',
            '需要在 HTTPS 安全连接下才能录音',
          )
        }
        throw createRecorderNamedError(
          'UnsupportedRecorderError',
          '当前浏览器不支持直录',
        )
      }

      const locked = await this.acquireLock(token)
      if (isStale()) {
        this.cleanupStaleStart(localStream)
        return
      }
      if (!locked) {
        throw createRecorderNamedError(
          'RecorderLockError',
          '另一个页面正在录音，请先结束那边的录音',
        )
      }

      const isDenied = await this.checkMicrophonePermissionDenied()
      if (isStale()) {
        this.cleanupStaleStart(localStream)
        return
      }
      if (isDenied) {
        throw createRecorderNamedError(
          'NotAllowedError',
          'Microphone permission denied',
        )
      }

      const preferredMicId = await resolvePreferredBuiltInMicDeviceId()
      if (isStale()) {
        this.cleanupStaleStart(localStream)
        return
      }

      const { stream, usedPreferredBuiltInMic } =
        await requestClassroomStreamWithMeta(preferredMicId)
      localStream = stream
      if (isStale()) {
        this.cleanupStaleStart(localStream)
        return
      }
      this.stream = stream
      this.micRoute = usedPreferredBuiltInMic ? 'builtin_mic' : 'default'
      this.micLabel = usedPreferredBuiltInMic
        ? '机身麦克风'
        : '系统默认麦克风'

      for (const track of stream.getAudioTracks()) {
        track.onended = () => {
          if (this.state === 'recording' || this.state === 'paused') {
            this.handleInterruption()
          }
        }
        track.onmute = () => {
          if (
            !this.disposed &&
            !this.externalPickerActive &&
            document.visibilityState !== 'hidden' &&
            (this.state === 'recording' || this.state === 'paused')
          ) {
            const health = evaluateForegroundStreamHealth(
              this.recorder,
              this.stream?.getAudioTracks() ?? [],
              this.state,
            )
            if (health === 'muted') {
              this.scheduleMutedGraceCheck()
            }
          }
        }
        track.onunmute = () => {
          if (this.disposed) return
          const health = evaluateForegroundStreamHealth(
            this.recorder,
            this.stream?.getAudioTracks() ?? [],
            this.state,
          )
          if (health === 'live') {
            this.clearMutedGraceCheck()
            this.hiddenAt = null
          }
        }
      }

      this.initAudioAnalyser(stream)

      const format = pickRecorderFormat()
      const recorder = this.createMediaRecorderInstance(stream, format.mimeType)
      const actualMimeType =
        recorder.mimeType || format.mimeType || 'audio/webm'
      const actualExt = recorder.mimeType
        ? inferExtFromMimeType(recorder.mimeType)
        : format.mimeType
          ? format.ext
          : inferExtFromMimeType(actualMimeType)

      let session: RecordingSession
      if (resumeTarget) {
        const existingChunks = await listChunks(resumeTarget.id)
        if (isStale()) {
          this.cleanupStaleStart(localStream)
          return
        }
        const maxChunkSegment = existingChunks.reduce(
          (max, item) => Math.max(max, item.segment),
          -1,
        )
        const nextSegment = Math.max(
          resumeTarget.segmentCount,
          maxChunkSegment + 1,
        )
        this.currentSegment = nextSegment
        this.chunkIndex = 0
        this.accumulatedMs = resumeTarget.durationMs
        this.bytes = resumeTarget.bytes

        const updated = await updateSession(resumeTarget.id, {
          status: 'recording',
          segmentCount: nextSegment + 1,
          mimeType: resumeTarget.mimeType || actualMimeType,
          ext: resumeTarget.ext || actualExt,
        })
        if (isStale()) {
          this.cleanupStaleStart(localStream)
          return
        }
        if (updated) {
          session = updated
        } else {
          session = await createSession({
            mimeType: actualMimeType,
            ext: actualExt,
          })
          if (isStale()) {
            void purgeSession(session.id).catch(() => {})
            this.cleanupStaleStart(localStream)
            return
          }
        }
      } else {
        this.currentSegment = 0
        this.chunkIndex = 0
        this.accumulatedMs = 0
        this.bytes = 0
        session = await createSession({
          mimeType: actualMimeType,
          ext: actualExt,
        })
        if (isStale()) {
          void purgeSession(session.id).catch(() => {})
          this.cleanupStaleStart(localStream)
          return
        }
      }

      this.session = session
      this.recorder = recorder
      this.softLimitWarned = this.accumulatedMs >= SOFT_LIMIT_MS
      this.hardLimitTriggered = false
      this.silentSinceMs = null
      this.clipSamples = []

      const segmentForRecorder = this.currentSegment
      const sessionIdForRecorder = session.id

      recorder.ondataavailable = (event: BlobEvent) => {
        if (!event.data || event.data.size <= 0) return
        const index = this.chunkIndex
        this.chunkIndex += 1
        const blob = event.data
        const at = Date.now()
        const elapsed = Math.round(this.getElapsedMs())

        this.writeQueue = this.writeQueue.then(async () => {
          try {
            const updated = await appendChunk(
              {
                sessionId: sessionIdForRecorder,
                segment: segmentForRecorder,
                index,
                blob,
                at,
              },
              elapsed,
            )
            if (updated && this.session?.id === sessionIdForRecorder) {
              this.session = updated
              this.bytes = updated.bytes
              this.emit()
            }
          } catch (err) {
            if (isQuotaExceededError(err)) {
              this.setWarning(
                'quota-exceeded',
                '本机存储空间不足，已自动暂停，请先完成并上传',
              )
              if (this.state === 'recording') {
                this.pause()
              }
            }
          }
        })
      }

      recorder.onerror = () => {
        if (this.state === 'recording' || this.state === 'paused') {
          this.handleInterruption()
        }
      }

      recorder.start(TIMESLICE_MS)

      this.activeSincePerf = performance.now()
      this.state = 'recording'
      this.wakeLockWanted = true
      this.attachLifecycleListeners()
      this.startTimers()
      this.emit()

      void this.requestWakeLock()
      this.checkStorageQuota()
    } catch (error) {
      if (isStale()) {
        this.cleanupStaleStart(localStream)
        return
      }
      this.wakeLockWanted = false
      this.stopMediaStream()
      this.closeAudioAnalyser()
      this.releaseWakeLock()
      this.stopTimers()
      this.detachLifecycleListeners()
      this.releaseLock()

      this.error = mapGetUserMediaError(error)
      this.micRoute = 'default'
      this.micLabel = '系统默认麦克风'
      this.state = 'error'
      this.emit()
    }
  }

  pause(): void {
    if (this.nativeMode) {
      if (this.state !== 'recording') return
      this.freezeClock()
      this.state = 'paused'
      this.nativeLevel = 0
      this.emit()
      const plugin = getNativeRecorderPlugin()
      void plugin?.pauseRecording().then(
        (res) => {
          if (this.disposed || !this.nativeMode) return
          if (typeof res?.elapsedMs === 'number') {
            this.accumulatedMs = this.nativeBaseMs + Math.max(0, res.elapsedMs)
          }
          if (typeof res?.bytesWritten === 'number') {
            this.bytes = this.nativeBaseBytes + Math.max(0, res.bytesWritten)
          }
          if (typeof res?.micRoute === 'string') {
            const route = normalizeNativeMicRoute(res.micRoute)
            this.micRoute = route
            this.micLabel = normalizeNativeMicLabel(res.micLabel, route)
          }
          if (this.session) {
            void updateSession(this.session.id, {
              status: 'paused',
              durationMs: Math.round(this.accumulatedMs),
              bytes: this.bytes,
            }).catch(() => {})
          }
          this.emit()
        },
        (err) => {
          if (this.disposed || !this.nativeMode) return
          this.setWarning('interrupted', mapNativeRecorderError(err).detail)
          void this.syncNativeStatus()
        },
      )
      return
    }

    if (this.state !== 'recording' || !this.recorder) return
    if (this.recorder.state !== 'recording') return

    this.freezeClock()
    try {
      this.recorder.requestData()
    } catch {
      // 忽略暂存末片异常
    }
    try {
      this.recorder.pause()
    } catch {
      this.handleInterruption()
      return
    }

    this.state = 'paused'
    this.silentSinceMs = null
    this.clipSamples = []

    if (this.session) {
      const sessionId = this.session.id
      const elapsed = Math.round(this.accumulatedMs)
      this.writeQueue = this.writeQueue.then(async () => {
        try {
          const updated = await updateSession(sessionId, {
            status: 'paused',
            durationMs: elapsed,
          })
          if (updated && this.session?.id === sessionId) {
            this.session = updated
          }
        } catch {
          // 忽略暂停状态落盘异常
        }
      })
    }

    this.emit()
  }

  async resume(): Promise<void> {
    if (this.state === 'interrupted') {
      if (this.session) {
        await this.start({ resumeSession: this.session })
      }
      return
    }

    if (this.nativeMode) {
      if (this.state !== 'paused') return
      const plugin = getNativeRecorderPlugin()
      if (!plugin) return
      try {
        await plugin.resumeRecording()
        if (this.disposed || !this.nativeMode) return
        this.activeSincePerf = performance.now()
        this.state = 'recording'
        if (this.session) {
          void updateSession(this.session.id, { status: 'recording' }).catch(
            () => {},
          )
        }
        this.emit()
        void this.syncNativeStatus()
      } catch (err) {
        if (this.disposed) return
        this.stopTimers()
        this.detachLifecycleListeners()
        this.releaseLock()
        this.nativeLevel = 0
        this.error = mapNativeRecorderError(err)
        this.state = 'error'
        this.emit()
      }
      return
    }

    if (this.state !== 'paused' || !this.recorder) return

    const tracks = this.stream?.getAudioTracks() ?? []
    if (
      tracks.length === 0 ||
      tracks.every((t) => t.readyState === 'ended') ||
      this.recorder.state === 'inactive'
    ) {
      this.handleInterruption()
      return
    }

    this.resumeAudioContextIfNeeded()

    try {
      this.recorder.resume()
    } catch {
      this.handleInterruption()
      return
    }

    this.activeSincePerf = performance.now()
    this.silentSinceMs = null
    this.clipSamples = []
    this.state = 'recording'
    this.wakeLockWanted = true

    if (this.session) {
      const sessionId = this.session.id
      this.writeQueue = this.writeQueue.then(async () => {
        try {
          const updated = await updateSession(sessionId, {
            status: 'recording',
          })
          if (updated && this.session?.id === sessionId) {
            this.session = updated
          }
        } catch {
          // 忽略恢复状态落盘异常
        }
      })
    }

    void this.requestWakeLock()
    this.emit()
  }

  async stop(): Promise<RecordingSession | null> {
    if (this.stopPromise) return this.stopPromise

    this.stopPromise = this.performStop()
    try {
      return await this.stopPromise
    } finally {
      this.stopPromise = null
    }
  }

  private async performStop(): Promise<RecordingSession | null> {
    if (this.nativeMode) {
      this.wakeLockWanted = false
      this.freezeClock()
      this.stopTimers()
      this.detachLifecycleListeners()
      this.state = 'stopping'
      this.nativeLevel = 0
      this.emit()

      const plugin = getNativeRecorderPlugin()
      let stoppedResult = null
      if (plugin) {
        try {
          stoppedResult = await plugin.stopRecording()
        } catch (err) {
          this.releaseLock()
          this.error = mapNativeRecorderError(err)
          this.state = 'error'
          this.emit()
          return null
        }
      }

      if (stoppedResult) {
        this.accumulatedMs =
          this.nativeBaseMs + Math.max(0, Number(stoppedResult.durationMs) || 0)
        this.bytes =
          this.nativeBaseBytes +
          Math.max(0, Number(stoppedResult.sizeBytes) || 0)
      }

      let finalSession = this.session
      if (finalSession) {
        const merged: RecordingSession = {
          ...finalSession,
          status: 'stopped',
          durationMs: Math.round(this.accumulatedMs),
          bytes: this.bytes,
          segmentCount: Math.max(1, this.nativeSessionIds.length),
          source: 'native',
          nativeSessionIds: [...this.nativeSessionIds],
          fileName: stoppedResult?.fileName || finalSession.fileName,
          updatedAt: Date.now(),
        }
        try {
          const updated = await updateSession(finalSession.id, {
            status: 'stopped',
            durationMs: merged.durationMs,
            bytes: merged.bytes,
            segmentCount: merged.segmentCount,
            source: 'native',
            nativeSessionIds: merged.nativeSessionIds,
            fileName: merged.fileName,
          })
          finalSession = updated ?? merged
        } catch {
          finalSession = merged
        }
        this.session = finalSession
      }

      this.releaseLock()
      this.state = 'stopped'
      this.emit()
      return finalSession
    }

    this.wakeLockWanted = false
    this.freezeClock()
    this.stopTimers()
    this.detachLifecycleListeners()
    this.state = 'stopping'
    this.emit()

    const activeRecorder = this.recorder
    this.recorder = null

    if (activeRecorder && activeRecorder.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        let settled = false
        const finish = () => {
          if (settled) return
          settled = true
          window.clearTimeout(fallbackTimer)
          resolve()
        }
        const fallbackTimer = window.setTimeout(finish, 4000)
        const prevOnStop = activeRecorder.onstop
        activeRecorder.onstop = (ev) => {
          prevOnStop?.call(activeRecorder, ev)
          finish()
        }

        try {
          if (activeRecorder.state === 'recording') {
            activeRecorder.requestData()
          }
        } catch {
          // 忽略末片请求异常
        }
        try {
          activeRecorder.stop()
        } catch {
          finish()
        }
      })
    }

    await this.writeQueue

    if (activeRecorder) {
      activeRecorder.ondataavailable = null
      activeRecorder.onerror = null
      activeRecorder.onstop = null
    }

    let finalSession = this.session
    if (finalSession) {
      const updated = await updateSession(finalSession.id, {
        status: 'stopped',
        durationMs: Math.round(this.accumulatedMs),
        segmentCount: Math.max(
          finalSession.segmentCount,
          this.currentSegment + 1,
        ),
      })
      if (updated) {
        finalSession = updated
        this.session = updated
        this.bytes = updated.bytes
      }
    }

    this.stopMediaStream()
    this.closeAudioAnalyser()
    this.releaseWakeLock()
    this.releaseLock()

    this.state = 'stopped'
    this.emit()
    return finalSession
  }

  async cancel(): Promise<void> {
    this.opToken += 1
    this.wakeLockWanted = false
    this.freezeClock()
    this.stopTimers()
    this.detachLifecycleListeners()

    const activeRecorder = this.recorder
    this.recorder = null
    if (activeRecorder) {
      activeRecorder.ondataavailable = null
      activeRecorder.onerror = null
      activeRecorder.onstop = null
      if (activeRecorder.state !== 'inactive') {
        try {
          activeRecorder.stop()
        } catch {
          // 忽略取消停录异常
        }
      }
    }

    this.stopMediaStream()
    this.closeAudioAnalyser()
    this.releaseWakeLock()
    this.releaseLock()

    if (this.nativeMode) {
      const idsToDiscard = new Set<string>(this.nativeSessionIds)
      if (this.nativeSessionId) idsToDiscard.add(this.nativeSessionId)
      const idToPurge = this.session?.id ?? null
      this.session = null
      this.nativeMode = false
      this.nativeSessionId = null
      this.nativeSessionIds = []
      this.nativeBaseMs = 0
      this.nativeBaseBytes = 0
      this.nativeLevel = null
      this.micRoute = 'default'
      this.micLabel = '系统默认麦克风'

      for (const sid of idsToDiscard) {
        await discardNativeRecording(sid)
      }
      if (idToPurge) {
        await purgeSession(idToPurge).catch(() => {})
      }

      this.accumulatedMs = 0
      this.bytes = 0
      this.warning = null
      this.error = null
      this.state = 'idle'
      this.emit()
      return
    }

    await this.writeQueue

    if (this.session) {
      const idToPurge = this.session.id
      this.session = null
      await purgeSession(idToPurge).catch(() => {})
    }

    this.accumulatedMs = 0
    this.bytes = 0
    this.warning = null
    this.error = null
    this.micRoute = 'default'
    this.micLabel = '系统默认麦克风'
    this.state = 'idle'
    this.emit()
  }

  dispose(): void {
    this.disposed = true
    this.opToken += 1
    this.wakeLockWanted = false
    this.freezeClock()
    this.stopTimers()
    this.detachLifecycleListeners()

    const activeRecorder = this.recorder
    this.recorder = null
    if (activeRecorder) {
      activeRecorder.ondataavailable = null
      activeRecorder.onerror = null
      activeRecorder.onstop = null
      if (activeRecorder.state !== 'inactive') {
        try {
          activeRecorder.stop()
        } catch {
          // 忽略卸载停录异常
        }
      }
    }

    if (
      this.nativeMode &&
      (this.state === 'recording' || this.state === 'paused')
    ) {
      // 意外卸载时安全停录保留 .m4a 文件，确保下次打开可通过恢复横幅找回
      void getNativeRecorderPlugin()?.stopRecording().catch(() => {})
    }
    this.nativeMode = false
    this.nativeLevel = null
    this.micRoute = 'default'
    this.micLabel = '系统默认麦克风'

    this.stopMediaStream()
    this.closeAudioAnalyser()
    this.releaseWakeLock()
    this.releaseLock()
    this.subscribers.clear()
  }
}
