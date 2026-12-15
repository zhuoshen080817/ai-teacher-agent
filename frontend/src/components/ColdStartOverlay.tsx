import { Button, Icon } from './ui'

export interface ColdStartOverlayProps {
  /** 是否已跨过 3 秒静默期并展示 Render 冷启动唤醒卡片 */
  showWakeupCard: boolean
  /** 本次连接已等待整秒数 */
  elapsedSeconds: number
  /** 冷启动瞬态故障触发的自动重连次数（0 表示首次连接等待中） */
  reconnectAttempt: number
  /** 立即重试连接 */
  onRetryNow: () => void
}

function getWakeupStageCopy(elapsedSeconds: number): string {
  if (elapsedSeconds < 15) {
    return '正在唤醒云端服务容器…'
  }
  if (elapsedSeconds < 35) {
    return '正在加载语音与动态板书引擎…'
  }
  return '即将完成最后初始化，请稍候…'
}

function getWakeupProgressScale(elapsedSeconds: number): number {
  const raw = 0.12 + 0.8 * (1 - Math.exp(-Math.max(0, elapsedSeconds) / 24))
  return Math.max(0.08, Math.min(0.92, raw))
}

export default function ColdStartOverlay({
  showWakeupCard,
  elapsedSeconds,
  reconnectAttempt,
  onRetryNow,
}: ColdStartOverlayProps) {
  const stageCopy = getWakeupStageCopy(elapsedSeconds)
  const progressScale = getWakeupProgressScale(elapsedSeconds)

  return (
    <main className="workspace-backdrop flex min-h-[100dvh] w-full flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-fg-1">
      {/* 与真实 TopBar 等高（移动 48px / 桌面 56px）的深色石墨顶栏轮廓，消除首屏布局跳动 */}
      <header
        aria-hidden="true"
        className="flex h-bar-compact shrink-0 items-center justify-between gap-2 border-b border-line-subtle bg-canvas px-3 lg:h-bar lg:px-4"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="chalk-skeleton-bar hidden h-7 w-7 rounded-sm lg:block" />
          <div className="chalk-skeleton-bar h-4 w-28" />
          <div className="chalk-skeleton-bar hidden h-3.5 w-16 sm:block" />
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <div className="chalk-skeleton-bar h-7 w-7 rounded-sm" />
          <div className="chalk-skeleton-bar h-7 w-7 rounded-sm" />
          <div className="chalk-skeleton-bar hidden h-7 w-7 rounded-sm lg:block" />
        </div>
      </header>

      <div className="flex flex-1 items-center justify-center px-4 py-8">
        {!showWakeupCard ? (
          <section
            role="status"
            aria-live="polite"
            aria-busy="true"
            aria-label="正在初始化工作台"
            className="stage-frame w-full max-w-5xl rounded-lg border border-line-subtle bg-stage p-6 shadow-e2 sm:p-8"
          >
            <div className="space-y-3">
              <div className="chalk-skeleton-bar h-6 w-44" />
              <div className="chalk-skeleton-bar h-3.5 w-[72%]" />
            </div>

            <div className="mt-6 rounded-md border border-line-subtle bg-surface-1 p-4 sm:p-5">
              <div className="flex items-center gap-3">
                <div className="chalk-skeleton-bar size-touch shrink-0 rounded-md" />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="chalk-skeleton-bar h-4 w-32" />
                  <div className="chalk-skeleton-bar h-3 w-[68%]" />
                </div>
              </div>
              <div className="chalk-skeleton-bar mt-4 h-11 w-full rounded-sm" />
            </div>

            <div className="mt-6 space-y-2.5">
              <div className="chalk-skeleton-bar h-3.5 w-28" />
              <div className="divide-y divide-line-subtle rounded-md border border-line-subtle bg-surface-1">
                <div className="space-y-2 p-4">
                  <div className="chalk-skeleton-bar h-3.5 w-[64%]" />
                  <div className="chalk-skeleton-bar h-3 w-[42%]" />
                </div>
                <div className="space-y-2 p-4">
                  <div className="chalk-skeleton-bar h-3.5 w-[54%]" />
                  <div className="chalk-skeleton-bar h-3 w-[36%]" />
                </div>
              </div>
            </div>
          </section>
        ) : (
          <section
            data-testid="cold-start-wakeup"
            role="status"
            aria-live="polite"
            aria-busy="true"
            className="stage-frame stage-frame-active w-full max-w-md rounded-lg border border-line-subtle bg-stage p-6 shadow-e2 sm:p-8"
          >
            <div className="flex items-center gap-3.5">
              <div className="flex size-touch shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
                <Icon name="refresh" className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h1 className="text-subtitle font-semibold text-fg-1">
                  云端私教正在唤醒中
                </h1>
                <p className="mt-0.5 text-meta text-fg-3">
                  李老师 1v1 动态课堂
                </p>
              </div>
            </div>

            <p className="mt-4 text-body text-fg-2">
              云端免费实例从休眠中启动，预计 20–50 秒，就绪后将自动进入课堂…
            </p>

            <div className="mt-6">
              <div className="flex items-center justify-between gap-2 text-meta">
                <span className="inline-flex min-w-0 items-center gap-2 text-fg-2">
                  <span
                    className="breathe-dot shrink-0"
                    aria-hidden="true"
                  />
                  <span className="truncate">{stageCopy}</span>
                </span>
                <span className="shrink-0 tabular-nums text-fg-3">
                  已等待 {elapsedSeconds}s
                </span>
              </div>

              <div
                aria-hidden="true"
                className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
              >
                <div
                  className="wakeup-progress-fill h-full w-full rounded-full bg-accent"
                  style={{ transform: `scaleX(${progressScale.toFixed(4)})` }}
                />
              </div>
            </div>

            {reconnectAttempt > 0 && (
              <div className="mt-4 flex items-center gap-2 rounded-sm border border-line-subtle bg-surface-2 px-3 py-2 text-meta text-fg-2">
                <span className="breathe-dot shrink-0" aria-hidden="true" />
                <span className="tabular-nums">
                  自动重连中（第 {reconnectAttempt} 次）…
                </span>
              </div>
            )}

            <div className="mt-6 flex flex-col gap-3 border-t border-line-subtle pt-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-meta text-fg-3">
                保持当前页面，就绪后将自动进入
              </p>
              <Button
                type="button"
                variant="secondary"
                size="md"
                onClick={onRetryNow}
                data-testid="cold-start-retry-btn"
                className="min-h-touch w-full sm:w-auto"
              >
                <Icon name="refresh" />
                立即重试
              </Button>
            </div>
          </section>
        )}
      </div>
    </main>
  )
}
