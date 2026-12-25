import { API_BASE_URL } from './apiBase'
import { apiFetch } from './auth'

const CACHE_LIMIT = 40
const BLOB_CACHE_MAX_BYTES = 16 * 1024 * 1024
const BLOB_CACHE_MAX_ITEM_BYTES = 4 * 1024 * 1024
const MIN_SPEED = 0.5
const MAX_SPEED = 2.0
const TTS_FETCH_TIMEOUT_MS = 12_000
const AUDIO_PLAY_START_TIMEOUT_MS = 8_000
const TTS_FETCH_MAX_RETRIES = 1

const SPEAKABLE_PATTERN = /[\p{L}\p{N}]/gu

export type TtsErrorCode =
  | 'timeout'
  | 'autoplay_blocked'
  | 'network'
  | 'server'
  | 'aborted'
  | 'playback'
  | 'unknown'

export class TtsError extends Error {
  readonly code: TtsErrorCode
  readonly retryable: boolean
  readonly status?: number

  constructor(
    code: TtsErrorCode,
    message: string,
    options: { retryable?: boolean; status?: number } = {},
  ) {
    super(message)
    this.name = 'TtsError'
    this.code = code
    this.retryable = options.retryable ?? true
    this.status = options.status
  }
}

const RAW_TECH_LEAK_RE =
  /The request|timed?\s*out|NotAllowedError|AbortError|Failed to fetch|Load failed|NetworkError|TypeError|DOMException|HTTP\s+\d{3}|InvalidParameter|Connection\s+reset|socket|model=|voice=/i

/** 统一把底层网络、超时、浏览器拦截等英文异常翻译为简洁中文，绝不暴露截断英文（如 The reque...）。 */
export function formatTtsErrorMessage(error: unknown): string {
  if (error instanceof TtsError) {
    switch (error.code) {
      case 'autoplay_blocked':
        return '浏览器拦截了自动朗读，已切换为静默图文伴读，点「重试本段」即可开启语音。'
      case 'timeout':
        return '语音加载超时，已切换为静默图文伴读，板书与翻段均可正常使用。'
      case 'network':
        return '网络暂时波动，已切换为静默图文伴读，可点「重试本段」重新加载语音。'
      case 'playback':
        return '音频播放暂时异常，已切换为静默图文伴读，可点「重试本段」重试。'
      case 'server':
        return '语音服务暂时繁忙，已切换为静默图文伴读，当前板书与操作不受影响。'
      case 'aborted':
        return ''
      default:
        return '语音通道暂时不可用，已切换为静默图文伴读，板书与操作均正常可用。'
    }
  }

  const name =
    error instanceof Error || error instanceof DOMException ? error.name : ''
  const rawMessage =
    error instanceof Error || error instanceof DOMException
      ? error.message
      : typeof error === 'string'
        ? error
        : ''
  const lower = rawMessage.toLowerCase()

  if (
    name === 'NotAllowedError' ||
    lower.includes('not allowed') ||
    lower.includes('user gesture') ||
    lower.includes('autoplay') ||
    lower.includes("play() failed")
  ) {
    return '浏览器拦截了自动朗读，已切换为静默图文伴读，点「重试本段」即可开启语音。'
  }

  if (
    name === 'TimeoutError' ||
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('504') ||
    rawMessage.includes('超时')
  ) {
    return '语音加载超时，已切换为静默图文伴读，板书与翻段均可正常使用。'
  }

  if (
    name === 'TypeError' ||
    lower.includes('failed to fetch') ||
    lower.includes('load failed') ||
    lower.includes('networkerror') ||
    lower.includes('network')
  ) {
    return '网络暂时波动，已切换为静默图文伴读，可点「重试本段」重新加载语音。'
  }

  if (name === 'AbortError' || lower.includes('aborted')) {
    return '语音加载已取消，已切换为静默图文伴读，可点「重试本段」重试。'
  }

  if (
    rawMessage &&
    /[\u4e00-\u9fff]/.test(rawMessage) &&
    rawMessage.length <= 56 &&
    !RAW_TECH_LEAK_RE.test(rawMessage)
  ) {
    return rawMessage
  }

  return '语音通道暂时不可用，已切换为静默图文伴读，板书与操作均正常可用。'
}

/** 清洗后没有任何文字/数字（纯符号）或极短时不调用 TTS，直接显示文字。 */
export function hasSpeakableText(text: string) {
  const matches = text.match(SPEAKABLE_PATTERN)
  return (matches?.length ?? 0) >= 2
}

// 仅缓存已成功落地的 Blob（绝不缓存悬空中的 Promise，防止挂起请求污染重试）
const blobCache = new Map<string, Blob | null>()
let blobCacheBytes = 0
const activePrefetchControllers = new Set<AbortController>()

let defaultSpeed = 1

export function clampTtsSpeed(speed: number) {
  if (!Number.isFinite(speed)) return 1
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed))
}

/** 设置默认语速；由后端 CosyVoice 原生合成，不使用 audio.playbackRate。 */
export function setTtsSpeed(speed: number) {
  defaultSpeed = clampTtsSpeed(speed)
}

export function getTtsSpeed() {
  return defaultSpeed
}

export function clearTtsClientCache() {
  cancelPrefetchTts()
  blobCache.clear()
  blobCacheBytes = 0
}

/** 中止所有后台预取请求，避免快速切段后僵尸连接抢占移动端 6 并发槽位。 */
export function cancelPrefetchTts() {
  for (const controller of activePrefetchControllers) {
    try {
      controller.abort()
    } catch {
      // ignore
    }
  }
  activePrefetchControllers.clear()
}

function cacheKey(text: string, speed: number) {
  return `${speed.toFixed(2)}::${text}`
}

function readBlobCache(key: string): Blob | null | undefined {
  if (!blobCache.has(key)) return undefined
  const value = blobCache.get(key) ?? null
  blobCache.delete(key)
  blobCache.set(key, value)
  return value
}

function writeBlobCache(key: string, value: Blob | null) {
  const size = value ? value.size : 0
  if (size > BLOB_CACHE_MAX_ITEM_BYTES || size > BLOB_CACHE_MAX_BYTES) {
    return
  }
  const existing = blobCache.get(key)
  if (existing !== undefined) {
    blobCacheBytes -= existing ? existing.size : 0
    blobCache.delete(key)
  }
  blobCache.set(key, value)
  blobCacheBytes += size
  while (blobCache.size > CACHE_LIMIT || blobCacheBytes > BLOB_CACHE_MAX_BYTES) {
    const oldestKey = blobCache.keys().next().value
    if (typeof oldestKey !== 'string') break
    const oldestVal = blobCache.get(oldestKey)
    blobCache.delete(oldestKey)
    blobCacheBytes -= oldestVal ? oldestVal.size : 0
  }
}

async function readErrorDetail(response: Response) {
  try {
    const data = (await response.json()) as { detail?: string }
    return typeof data.detail === 'string' ? data.detail : ''
  } catch {
    return ''
  }
}

function waitAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new TtsError('aborted', '语音请求已取消', { retryable: false }))
      return
    }
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort() {
      globalThis.clearTimeout(timer)
      reject(new TtsError('aborted', '语音请求已取消', { retryable: false }))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

interface RequestTtsOptions {
  signal?: AbortSignal
  fetchTimeoutMs?: number
  maxRetries?: number
  bypassCache?: boolean
}

async function requestTtsBlob(
  text: string,
  speed: number,
  options: RequestTtsOptions = {},
): Promise<Blob | null> {
  const key = cacheKey(text, speed)
  if (options.bypassCache) {
    const existing = blobCache.get(key)
    if (existing !== undefined) {
      blobCacheBytes -= existing ? existing.size : 0
      blobCache.delete(key)
    }
  } else {
    const cached = readBlobCache(key)
    if (cached !== undefined) return cached
  }

  const outerSignal = options.signal
  const timeoutMs = Math.max(20, options.fetchTimeoutMs ?? TTS_FETCH_TIMEOUT_MS)
  const maxRetries = Math.max(0, options.maxRetries ?? TTS_FETCH_MAX_RETRIES)

  let lastError: TtsError | null = null

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (outerSignal?.aborted) {
      throw new TtsError('aborted', '语音请求已取消', { retryable: false })
    }
    if (attempt > 0) {
      await waitAbortable(300 * attempt, outerSignal)
    }

    const attemptController = new AbortController()
    let timedOut = false
    const onOuterAbort = () => {
      attemptController.abort()
    }
    if (outerSignal) {
      if (outerSignal.aborted) {
        throw new TtsError('aborted', '语音请求已取消', { retryable: false })
      }
      outerSignal.addEventListener('abort', onOuterAbort, { once: true })
    }
    const timeoutTimer = globalThis.setTimeout(() => {
      timedOut = true
      attemptController.abort()
    }, timeoutMs)

    try {
      const response = await apiFetch(`${API_BASE_URL}/api/tts`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ text, speed }),
        signal: attemptController.signal,
      })

      // 后端判断文本无需朗读时返回 204，前端直接跳过播放
      if (response.status === 204) {
        writeBlobCache(key, null)
        return null
      }

      if (!response.ok) {
        const detail = await readErrorDetail(response)
        const status = response.status
        if (status === 401 || status === 403 || status === 400) {
          throw new TtsError('server', detail || '语音请求被拒绝', {
            retryable: false,
            status,
          })
        }
        if (status === 504 || status === 408) {
          // 504 已代表上游超时，立即切静默图文伴读，不再盲目长等重试
          throw new TtsError('timeout', detail || '语音加载超时', {
            retryable: false,
            status,
          })
        }
        const retryableStatus = status === 502 || status === 503
        const err = new TtsError('server', detail || '语音服务暂时繁忙', {
          retryable: retryableStatus,
          status,
        })
        if (retryableStatus && attempt < maxRetries) {
          lastError = err
          continue
        }
        throw err
      }

      const blob = await response.blob()
      writeBlobCache(key, blob)
      return blob
    } catch (error) {
      if (outerSignal?.aborted) {
        throw new TtsError('aborted', '语音请求已取消', { retryable: false })
      }
      if (timedOut) {
        throw new TtsError('timeout', '语音加载超时', { retryable: false })
      }
      if (error instanceof TtsError) {
        if (!error.retryable || attempt >= maxRetries) {
          throw error
        }
        lastError = error
        continue
      }

      const rawMsg =
        error instanceof Error || error instanceof DOMException
          ? error.message.toLowerCase()
          : ''
      if (rawMsg.includes('timed out') || rawMsg.includes('timeout')) {
        throw new TtsError('timeout', '语音加载超时', { retryable: false })
      }

      const netErr = new TtsError('network', '网络暂时波动', {
        retryable: true,
      })
      if (attempt < maxRetries) {
        lastError = netErr
        continue
      }
      throw netErr
    } finally {
      globalThis.clearTimeout(timeoutTimer)
      outerSignal?.removeEventListener('abort', onOuterAbort)
    }
  }

  throw lastError ?? new TtsError('unknown', '语音加载失败')
}

/** 提前合成下一段音频（低优先级、可随切段立即中止），减少连播等待。 */
export function prefetchTts(text: string, speed?: number) {
  const clean = text.trim()
  if (!clean || !hasSpeakableText(clean)) return
  const clamped = clampTtsSpeed(speed ?? defaultSpeed)
  if (readBlobCache(cacheKey(clean, clamped)) !== undefined) return

  const controller = new AbortController()
  activePrefetchControllers.add(controller)
  void requestTtsBlob(clean, clamped, {
    signal: controller.signal,
    maxRetries: 0,
  })
    .catch(() => undefined)
    .finally(() => {
      activePrefetchControllers.delete(controller)
    })
}

export interface TtsPlayback {
  /** 音频真正开始播放时 resolve(true)，失败或取消时 resolve(false) */
  started: Promise<boolean>
  finished: Promise<void>
  stop: () => void
}

export interface TtsProgress {
  currentTime: number
  duration: number
  ratio: number
}

export interface PlayTtsOptions {
  speed?: number
  signal?: AbortSignal
  fetchTimeoutMs?: number
  playStartTimeoutMs?: number
  maxRetries?: number
  bypassCache?: boolean
  onProgress?: (progress: TtsProgress) => void
  /** 仅在音频真正启动/结束时回调底层 HTMLAudioElement，用于口型振幅分析（绝不阻塞或干扰播放） */
  onAudioElement?: (audio: HTMLAudioElement | null) => void
}

function classifyPlayRejection(error: unknown): TtsError {
  if (error instanceof TtsError) return error
  const name =
    error instanceof Error || error instanceof DOMException ? error.name : ''
  const msg =
    error instanceof Error || error instanceof DOMException
      ? error.message.toLowerCase()
      : ''
  if (
    name === 'NotAllowedError' ||
    msg.includes('not allowed') ||
    msg.includes('user gesture') ||
    msg.includes('autoplay') ||
    msg.includes('play() failed')
  ) {
    return new TtsError('autoplay_blocked', '浏览器拦截了自动朗读', {
      retryable: true,
    })
  }
  if (name === 'AbortError' || msg.includes('aborted')) {
    return new TtsError('aborted', '语音播放已取消', { retryable: false })
  }
  return new TtsError('playback', '音频播放暂时异常', { retryable: true })
}

/**
 * 请求 /api/tts 并用 Audio 播放，返回可立即中止（含 AbortController 断网）的播放句柄。
 * 架构红线：任何超时、504、Safari 拦截或加载卡死都必须在有界时间内退出，绝不永久挂起。
 */
export function playTts(text: string, options: PlayTtsOptions = {}): TtsPlayback {
  const speed = clampTtsSpeed(options.speed ?? defaultSpeed)
  const playStartTimeoutMs = Math.max(
    20,
    options.playStartTimeoutMs ?? AUDIO_PLAY_START_TIMEOUT_MS,
  )

  const controller = new AbortController()
  let stopped = false
  let audio: HTMLAudioElement | null = null
  let objectUrl: string | null = null
  let rafId = 0
  let playWatchdogTimer: ReturnType<typeof setTimeout> | null = null

  let resolveFinished: () => void = () => {}
  let rejectFinished: (reason: unknown) => void = () => {}
  let resolvedStarted = false
  let resolveStarted: (didStart: boolean) => void = () => {}

  const started = new Promise<boolean>((resolve) => {
    resolveStarted = (didStart: boolean) => {
      if (resolvedStarted) return
      resolvedStarted = true
      resolve(didStart)
    }
  })

  const finished = new Promise<void>((resolve, reject) => {
    resolveFinished = resolve
    rejectFinished = reject
  })

  function emitProgress(forceRatio?: number) {
    if (!options.onProgress) return
    if (typeof forceRatio === 'number') {
      options.onProgress({
        currentTime: audio?.currentTime ?? 0,
        duration: audio && Number.isFinite(audio.duration) ? audio.duration : 0,
        ratio: Math.max(0, Math.min(1, forceRatio)),
      })
      return
    }
    if (!audio) return
    const duration = Number.isFinite(audio.duration) ? audio.duration : 0
    const currentTime = Number.isFinite(audio.currentTime)
      ? audio.currentTime
      : 0
    const ratio =
      duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0
    options.onProgress({ currentTime, duration, ratio })
  }

  function tickProgress() {
    if (stopped || !audio) return
    emitProgress()
    if (
      !audio.paused &&
      !audio.ended &&
      typeof globalThis.requestAnimationFrame === 'function'
    ) {
      rafId = globalThis.requestAnimationFrame(tickProgress)
    }
  }

  function clearPlayWatchdog() {
    if (playWatchdogTimer !== null) {
      globalThis.clearTimeout(playWatchdogTimer)
      playWatchdogTimer = null
    }
  }

  function cleanup() {
    clearPlayWatchdog()
    if (rafId && typeof globalThis.cancelAnimationFrame === 'function') {
      globalThis.cancelAnimationFrame(rafId)
      rafId = 0
    }
    if (audio) {
      options.onAudioElement?.(null)
      audio.onended = null
      audio.onerror = null
      audio.ontimeupdate = null
      audio.onstalled = null
      try {
        audio.pause()
        audio.src = ''
      } catch {
        // ignore audio teardown error
      }
    }
    if (objectUrl) {
      try {
        URL.revokeObjectURL(objectUrl)
      } catch {
        // ignore
      }
      objectUrl = null
    }
    audio = null
    options.signal?.removeEventListener('abort', onExternalAbort)
  }

  function complete() {
    if (stopped) return
    emitProgress(1)
    stopped = true
    resolveStarted(true)
    cleanup()
    resolveFinished()
  }

  function fail(error: unknown) {
    if (stopped) return
    stopped = true
    resolveStarted(false)
    cleanup()
    rejectFinished(error)
  }

  function stop() {
    if (stopped) return
    stopped = true
    controller.abort()
    resolveStarted(false)
    cleanup()
    resolveFinished()
  }

  function onExternalAbort() {
    stop()
  }

  if (options.signal) {
    if (options.signal.aborted) {
      stop()
      return { started, finished, stop }
    }
    options.signal.addEventListener('abort', onExternalAbort, { once: true })
  }

  if (!hasSpeakableText(text)) {
    // 纯符号/纯空文本：不请求 TTS，文字仍然由界面直接展示
    complete()
    return { started, finished, stop }
  }

  void requestTtsBlob(text, speed, {
    signal: controller.signal,
    fetchTimeoutMs: options.fetchTimeoutMs,
    maxRetries: options.maxRetries,
    bypassCache: options.bypassCache,
  })
    .then(async (blob) => {
      if (stopped) return
      if (!blob) {
        complete()
        return
      }

      if (typeof globalThis.Audio !== 'function') {
        fail(new TtsError('playback', '当前环境不支持音频播放'))
        return
      }

      objectUrl = URL.createObjectURL(blob)
      const element = new globalThis.Audio(objectUrl)
      audio = element
      element.preload = 'auto'
      ;(element as HTMLAudioElement & { playsInline?: boolean }).playsInline = true
      element.onended = complete
      element.onerror = () =>
        fail(new TtsError('playback', '音频播放暂时异常'))
      element.ontimeupdate = () => emitProgress()

      // iOS Safari 弱网或 Blob 加载挂起看门狗：避免 play() Promise 永远不 settle
      const playPromise = new Promise<void>((resolve, reject) => {
        playWatchdogTimer = globalThis.setTimeout(() => {
          reject(new TtsError('timeout', '语音加载超时'))
        }, playStartTimeoutMs)
        Promise.resolve(element.play()).then(
          () => {
            clearPlayWatchdog()
            resolve()
          },
          (err) => {
            clearPlayWatchdog()
            reject(classifyPlayRejection(err))
          },
        )
      })

      await playPromise
      if (stopped) {
        cleanup()
        return
      }
      options.onAudioElement?.(element)
      resolveStarted(true)
      emitProgress(0.02)
      if (
        options.onProgress &&
        typeof globalThis.requestAnimationFrame === 'function'
      ) {
        rafId = globalThis.requestAnimationFrame(tickProgress)
      }
    })
    .catch((error) => {
      if (stopped) return
      if (error instanceof TtsError && error.code === 'aborted') {
        stop()
        return
      }
      fail(error)
    })

  return { started, finished, stop }
}
