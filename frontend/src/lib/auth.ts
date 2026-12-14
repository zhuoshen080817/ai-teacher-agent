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

export async function fetchAuthStatus(signal?: AbortSignal): Promise<AuthStatus> {
  const response = await fetch(`${API_BASE_URL}/api/auth/status`, {
    method: 'GET',
    credentials: DEFAULT_CREDENTIALS,
    cache: 'no-store',
    signal,
  })
  if (!response.ok) {
    throw new Error(`认证状态检查失败（HTTP ${response.status}）`)
  }
  const data = (await response.json()) as Partial<AuthStatus>
  return {
    auth_required: Boolean(data.auth_required),
    authenticated: Boolean(data.authenticated),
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
