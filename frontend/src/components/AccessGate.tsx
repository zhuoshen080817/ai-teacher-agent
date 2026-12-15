import { useEffect, useState, type FormEvent } from 'react'
import { Button, Icon, IconButton } from './ui'
import { loginWithAccessToken } from '../lib/auth'

export interface AccessGateProps {
  notice?: string
  onAuthenticated: () => void
}

export default function AccessGate({
  notice = '',
  onAuthenticated,
}: AccessGateProps) {
  const [token, setToken] = useState('')
  const [showToken, setShowToken] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const [cooldownSeconds, setCooldownSeconds] = useState(0)

  useEffect(() => {
    if (cooldownSeconds <= 0) return
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [cooldownSeconds])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting || cooldownSeconds > 0) return
    if (!token.trim()) {
      setErrorMessage('请输入访问口令')
      return
    }

    setSubmitting(true)
    setErrorMessage('')

    try {
      const result = await loginWithAccessToken(token)
      if (result.ok) {
        setToken('')
        onAuthenticated()
        return
      }
      if (result.status === 429 && result.retryAfter) {
        setCooldownSeconds(result.retryAfter)
      }
      setErrorMessage(result.detail)
    } catch {
      setErrorMessage('无法连接到后端服务，请稍后重试')
    } finally {
      setSubmitting(false)
    }
  }

  const displayError =
    cooldownSeconds > 0
      ? `尝试次数过多，请在 ${cooldownSeconds} 秒后再试`
      : errorMessage

  return (
    <main className="workspace-backdrop flex min-h-[100dvh] w-full flex-col items-center justify-start px-4 py-8 pt-[calc(env(safe-area-inset-top)+12dvh)] pb-[env(safe-area-inset-bottom)] text-fg-1 sm:justify-center sm:pt-[env(safe-area-inset-top)]">
      <section
        aria-labelledby="access-gate-title"
        className="stage-frame w-full max-w-sm rounded-lg border border-line-subtle bg-stage p-6 shadow-e2 sm:p-8"
      >
        <div className="flex items-center gap-3">
          <div className="flex size-touch shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
            <Icon name="lock" className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h1
              id="access-gate-title"
              className="text-subtitle font-semibold text-fg-1"
            >
              AI 互动私教
            </h1>
            <p className="mt-0.5 text-meta text-fg-3">私人工作台访问保护</p>
          </div>
        </div>

        <p className="mt-5 text-body text-fg-2">
          当前服务已开启访问口令门禁，请输入口令以解锁课堂与语音交互功能。
        </p>

        {notice && !displayError && (
          <div
            role="status"
            className="mt-4 rounded-sm border border-line-subtle bg-surface-2 px-3 py-2 text-meta text-fg-2"
          >
            {notice}
          </div>
        )}

        <form onSubmit={(event) => void handleSubmit(event)} className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="access-token-input"
              className="block text-meta font-medium text-fg-2"
            >
              访问口令
            </label>
            <div className="relative">
              <input
                id="access-token-input"
                data-testid="access-token-input"
                type={showToken ? 'text' : 'password'}
                name="access-token"
                autoComplete="current-password"
                autoFocus={
                  typeof window !== 'undefined' &&
                  window.matchMedia('(pointer: fine)').matches
                }
                value={token}
                onChange={(event) => {
                  setToken(event.target.value)
                  if (errorMessage) setErrorMessage('')
                }}
                placeholder="输入 ACCESS_TOKEN 口令"
                disabled={submitting || cooldownSeconds > 0}
                className="mt-2 min-h-touch w-full rounded-sm border border-line bg-surface-2 py-2.5 pl-3.5 pr-12 text-body text-fg-1 placeholder:text-fg-3 transition-colors focus:border-accent focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
              />
              <IconButton
                icon={showToken ? 'eye-off' : 'eye'}
                label={showToken ? '隐藏口令' : '显示口令'}
                onClick={() => setShowToken((prev) => !prev)}
                disabled={submitting || cooldownSeconds > 0}
                className="absolute right-0 top-2 lg:right-1.5 lg:top-3.5"
              />
            </div>
          </div>

          {displayError && (
            <div
              role="alert"
              data-testid="access-gate-error"
              className="rounded-sm bg-danger-soft px-3 py-2 text-meta text-danger"
            >
              {displayError}
            </div>
          )}

          <Button
            type="submit"
            variant="primary"
            size="lg"
            data-testid="access-token-submit"
            disabled={submitting || cooldownSeconds > 0 || !token.trim()}
            className="w-full"
          >
            {submitting
              ? '正在验证…'
              : cooldownSeconds > 0
                ? `冷却中（${cooldownSeconds}s）`
                : '解锁进入工作台'}
          </Button>
        </form>

        <p className="mt-5 text-meta text-fg-3">
          验证通过后将签发加密 HttpOnly 会话，不会在地址栏或本地明文保存口令。
        </p>
      </section>

      <p className="mt-6 text-center text-meta text-fg-3">
        李老师 1v1 动态课堂 · 私人工作台
      </p>
    </main>
  )
}
