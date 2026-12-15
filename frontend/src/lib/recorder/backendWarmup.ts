import { API_BASE_URL } from '../apiBase'

const ATTEMPT_TIMEOUT_MS = 8000
const RETRY_INTERVAL_MS = 3500
const MAX_WAIT_MS = 75000

export const WARMUP_TIMEOUT_MESSAGE =
  '云端服务唤醒超时，录音已安全保存在本机，请稍后点「继续上传」'

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
      return
    }
    const onAbort = () => {
      window.clearTimeout(timerId)
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    const timerId = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export async function waitForBackendReady(signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + MAX_WAIT_MS

  while (!signal?.aborted) {
    const attemptController = new AbortController()
    const onOuterAbort = () => attemptController.abort()
    signal?.addEventListener('abort', onOuterAbort, { once: true })
    const timeoutId = window.setTimeout(
      () => attemptController.abort(),
      ATTEMPT_TIMEOUT_MS,
    )

    try {
      const response = await fetch(`${API_BASE_URL}/api/health`, {
        method: 'GET',
        cache: 'no-store',
        signal: attemptController.signal,
      })
      if (response.ok) {
        return
      }
    } catch {
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException('Aborted', 'AbortError')
      }
    } finally {
      window.clearTimeout(timeoutId)
      signal?.removeEventListener('abort', onOuterAbort)
    }

    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      throw new Error(WARMUP_TIMEOUT_MESSAGE)
    }

    await sleepWithAbort(Math.min(RETRY_INTERVAL_MS, remaining), signal)
  }

  throw signal.reason ?? new DOMException('Aborted', 'AbortError')
}
