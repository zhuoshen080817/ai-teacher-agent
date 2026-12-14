import { API_BASE_URL } from './apiBase'

export interface AuthStatus {
  auth_required: boolean
  authenticated: boolean
}

export type LoginResult =
  | { ok: true }
  | { ok: false; status: number; detail: string; retryAfter?: number }

const DEFAULT_CREDENTIALS: RequestCredentials = API_BASE_URL
  ? 'include'
  : 'same-origin'

const unauthorizedListeners = new Set<() => void>()

export function onUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener)
  return () => {
    unauthorizedListeners.delete(listener)
  }
}

export function notifyUnauthorized(): void {
  for (const listener of unauthorizedListeners) {
    try {
      listener()
    } catch {
      // 单个监听器异常不得阻断其他 401 回收动作
    }
  }
}

function extractUrlString(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  return input.url
}

function isAuthControlPath(input: RequestInfo | URL): boolean {
  const raw = extractUrlString(input)
  try {
    const base =
      typeof window !== 'undefined' ? window.location.origin : 'http://localhost'
    const pathname = new URL(raw, base).pathname
    return (
      pathname === '/api/auth/login' ||
      pathname === '/api/auth/logout' ||
      pathname === '/api/auth/status' ||
      pathname === '/api/health'
    )
  } catch {
    return false
  }
}

/**
 * 统一业务 API 请求包装：
 * - 始终携带 `credentials: 'same-origin'`（跨源显式配置时自动切换 `'include'`），保障 HttpOnly Cookie 透传；
 * - 任一受保护接口返回 HTTP 401 时立即触发全局未授权回收，切回访问门禁页。
 */
export async function apiFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const response = await fetch(input, {
    ...init,
    credentials: init?.credentials ?? DEFAULT_CREDENTIALS,
  })
  if (response.status === 401 && !isAuthControlPath(input)) {
    notifyUnauthorized()
  }
  return response
}

export class AuthStatusError extends Error {
  readonly status?: number

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'AuthStatusError'
    this.status = status
  }
}

export function isColdStartRetryableError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') {
    return false
  }
  if (error instanceof AuthStatusError) {
    return (
      error.status === undefined ||
      error.status === 502 ||
      error.status === 503 ||
      error.status === 504
    )
  }
  return error instanceof TypeError
}

export async function fetchAuthStatus(signal?: AbortSignal): Promise<AuthStatus> {
  const response = await fetch(`${API_BASE_URL}/api/auth/status`, {
    method: 'GET',
    credentials: DEFAULT_CREDENTIALS,
    cache: 'no-store',
    signal,
  })
  if (!response.ok) {
    throw new AuthStatusError(
      `认证状态检查失败（HTTP ${response.status}）`,
      response.status,
    )
  }
  let data: Partial<AuthStatus>
  try {
    data = (await response.json()) as Partial<AuthStatus>
  } catch {
    throw new AuthStatusError('云端服务正在完成初始化响应，请稍候…', 503)
  }
  return {
    auth_required: Boolean(data.auth_required),
    authenticated: Boolean(data.authenticated),
  }
}

export interface AuthProbeOptions {
  wakeupDelayMs?: number
  retryIntervalMs?: number
  maxRetryWindowMs?: number
  onWakeupDelayElapsed: () => void
  onElapsedSeconds: (seconds: number) => void
  onReconnectAttempt: (attempt: number) => void
  onSuccess: (info: AuthStatus) => void
  onError: (message: string) => void
}

export interface AuthProbeHandle {
  retryNow: () => void
  dispose: () => void
}

/**
 * 启动期认证探针（兼容 Render 免费容器休眠冷启动唤醒）：
 * - 3s 静默阈值后触发冷启动安抚回调；
 * - 75s 窗口内遇到 502/503/504 或网络中断时每 3.5s 自动重试，不抛硬错；
 * - 卸载或成功连通时立即中止在途请求并释放全部定时器。
 */
export function startAuthStatusProbe({
  wakeupDelayMs = 3000,
  retryIntervalMs = 3500,
  maxRetryWindowMs = 75000,
  onWakeupDelayElapsed,
  onElapsedSeconds,
  onReconnectAttempt,
  onSuccess,
  onError,
}: AuthProbeOptions): AuthProbeHandle {
  let disposed = false
  let activeController: AbortController | null = null
  let retryTimer: number | null = null
  let attemptCount = 0
  const startedAt = Date.now()

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const wakeupTimer = window.setTimeout(() => {
    if (!disposed) {
      onWakeupDelayElapsed()
    }
  }, wakeupDelayMs)

  const elapsedTicker = window.setInterval(() => {
    if (!disposed) {
      onElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000))
    }
  }, 1000)

  const runAttempt = () => {
    if (disposed) return
    clearRetryTimer()
    activeController?.abort()
    const controller = new AbortController()
    activeController = controller

    fetchAuthStatus(controller.signal)
      .then((info) => {
        if (disposed || controller.signal.aborted) return
        onSuccess(info)
      })
      .catch((error: unknown) => {
        if (disposed || controller.signal.aborted) return

        const elapsedMs = Date.now() - startedAt
        if (
          isColdStartRetryableError(error) &&
          elapsedMs < maxRetryWindowMs
        ) {
          attemptCount += 1
          onReconnectAttempt(attemptCount)
          const remainingMs = maxRetryWindowMs - elapsedMs
          const nextDelay = Math.min(
            retryIntervalMs,
            Math.max(400, remainingMs),
          )
          retryTimer = window.setTimeout(() => {
            retryTimer = null
            runAttempt()
          }, nextDelay)
          return
        }

        onError(error instanceof Error ? error.message : '无法连接后端服务')
      })
  }

  runAttempt()

  return {
    retryNow() {
      if (disposed) return
      attemptCount += 1
      onReconnectAttempt(attemptCount)
      runAttempt()
    },
    dispose() {
      disposed = true
      clearRetryTimer()
      window.clearTimeout(wakeupTimer)
      window.clearInterval(elapsedTicker)
      activeController?.abort()
      activeController = null
    },
  }
}

export async function loginWithAccessToken(token: string): Promise<LoginResult> {
  const response = await fetch(`${API_BASE_URL}/api/auth/login`, {
    method: 'POST',
    credentials: DEFAULT_CREDENTIALS,
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  })

  if (response.ok) {
    return { ok: true }
  }

  let detail = ''
  let retryAfter: number | undefined
  try {
    const data = (await response.json()) as {
      detail?: string
      retry_after?: number
    }
    if (typeof data.detail === 'string' && data.detail.trim()) {
      detail = data.detail.trim()
    }
    if (typeof data.retry_after === 'number' && data.retry_after > 0) {
      retryAfter = Math.ceil(data.retry_after)
    }
  } catch {
    // 非 JSON 错误体忽略并回退默认文案
  }

  const headerRetry = response.headers.get('Retry-After')
  if (retryAfter === undefined && headerRetry) {
    const parsed = Number.parseInt(headerRetry, 10)
    if (Number.isFinite(parsed) && parsed > 0) {
      retryAfter = parsed
    }
  }

  if (response.status === 429) {
    const seconds = retryAfter ?? 60
    return {
      ok: false,
      status: 429,
      retryAfter: seconds,
      detail: detail || `口令错误次数过多，请在 ${seconds} 秒后重试`,
    }
  }

  return {
    ok: false,
    status: response.status,
    detail: detail || '访问口令错误，请检查后重试',
  }
}

export async function logoutAccessSession(): Promise<void> {
  try {
    await fetch(`${API_BASE_URL}/api/auth/logout`, {
      method: 'POST',
      credentials: DEFAULT_CREDENTIALS,
      cache: 'no-store',
    })
  } catch {
    // 即使网络波动，前端也必须立即回退至门禁页
  }
}
