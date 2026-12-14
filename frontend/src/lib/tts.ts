import { API_BASE_URL } from './apiBase'
import { apiFetch } from './auth'

const CACHE_LIMIT = 60
const MIN_SPEED = 0.5
const MAX_SPEED = 2.0
const TTS_FETCH_MAX_RETRIES = 2

const SPEAKABLE_PATTERN = /[\p{L}\p{N}]/gu

/** 清洗后没有任何文字/数字（纯符号）或极短时不调用 TTS，直接显示文字。 */
export function hasSpeakableText(text: string) {
  const matches = text.match(SPEAKABLE_PATTERN)
  return (matches?.length ?? 0) >= 2
}

const blobCache = new Map<string, Promise<Blob | null>>()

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

function cacheKey(text: string, speed: number) {
  return `${speed.toFixed(2)}::${text}`
}

async function readErrorDetail(response: Response) {
  try {
    const data = (await response.json()) as { detail?: string }
    return typeof data.detail === 'string' ? data.detail : ''
  } catch {
    return ''
  }
}

function requestTtsBlob(
  text: string,
  speed: number,
): Promise<Blob | null> {
  const key = cacheKey(text, speed)
  const cached = blobCache.get(key)
  if (cached) return cached

  const fetchWithRetry = async (): Promise<Blob | null> => {
    let lastError: unknown = null
    for (let attempt = 0; attempt <= TTS_FETCH_MAX_RETRIES; attempt += 1) {
      if (attempt > 0) {
        await new Promise((resolve) =>
          window.setTimeout(resolve, 350 * attempt),
        )
      }
      try {
        const response = await apiFetch(`${API_BASE_URL}/api/tts`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ text, speed }),
        })
        // 后端判断文本无需朗读时返回 204，前端直接跳过播放
        if (response.status === 204) return null
        if (!response.ok) {
          const detail = await readErrorDetail(response)
          const err = new Error(
            detail || `语音合成失败（HTTP ${response.status}）`,
          )
          if (response.status === 401 || response.status === 403) {
            throw err
          }
          const retryableStatus =
            response.status === 502 ||
            response.status === 503 ||
            response.status === 504
          if (retryableStatus && attempt < TTS_FETCH_MAX_RETRIES) {
            lastError = err
            continue
          }
          throw err
        }
        return await response.blob()
      } catch (error) {
        lastError = error
        const message =
          error instanceof Error ? error.message.toLowerCase() : ''
        const isClientReject =
          message.includes('400') ||
          message.includes('401') ||
          message.includes('未授权') ||
          message.includes('不能为空')
        if (!isClientReject && attempt < TTS_FETCH_MAX_RETRIES) {
          continue
        }
        throw error
      }
    }
    throw lastError instanceof Error ? lastError : new Error('语音合成请求失败')
  }

  const request = fetchWithRetry()

  blobCache.set(key, request)
  if (blobCache.size > CACHE_LIMIT) {
    const oldest = blobCache.keys().next().value
    if (typeof oldest === 'string') blobCache.delete(oldest)
  }
  request.catch(() => blobCache.delete(key))

  return request
}

/** 提前合成下一段音频，减少自动连播时的等待。 */
export function prefetchTts(text: string, speed?: number) {
  void requestTtsBlob(text, clampTtsSpeed(speed ?? defaultSpeed)).catch(
    () => undefined,
  )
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

interface PlayTtsOptions {
  speed?: number
  onProgress?: (progress: TtsProgress) => void
}

/** 请求 /api/tts 并用 Audio 播放，返回可中止的播放句柄并持续回调播放进度。 */
export function playTts(text: string, options: PlayTtsOptions = {}): TtsPlayback {
  const speed = clampTtsSpeed(options.speed ?? defaultSpeed)

  let stopped = false
  let audio: HTMLAudioElement | null = null
  let objectUrl: string | null = null
  let rafId = 0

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
    if (!audio.paused && !audio.ended) {
      rafId = window.requestAnimationFrame(tickProgress)
    }
  }

  function cleanup() {
    if (rafId) {
      window.cancelAnimationFrame(rafId)
      rafId = 0
    }
    if (audio) {
      audio.onended = null
      audio.onerror = null
      audio.ontimeupdate = null
      audio.pause()
      audio.src = ''
    }
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl)
      objectUrl = null
    }
    audio = null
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
    resolveStarted(false)
    cleanup()
    resolveFinished()
  }

  if (!hasSpeakableText(text)) {
    // 纯符号/纯空文本：不请求 TTS，文字仍然由界面直接展示
    complete()
    return { started, finished, stop }
  }

  void requestTtsBlob(text, speed)
    .then(async (blob) => {
      if (stopped) return
      if (!blob) {
        complete()
        return
      }

      objectUrl = URL.createObjectURL(blob)
      audio = new Audio(objectUrl)
      audio.preload = 'auto'
      audio.onended = complete
      audio.onerror = () => fail(new Error('音频播放失败'))
      audio.ontimeupdate = () => emitProgress()

      await audio.play()
      if (stopped) {
        cleanup()
        return
      }
      resolveStarted(true)
      emitProgress(0.02)
      if (options.onProgress) {
        rafId = window.requestAnimationFrame(tickProgress)
      }
    })
    .catch(fail)

  return { started, finished, stop }
}
