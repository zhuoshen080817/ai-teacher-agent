import { useEffect, useRef, useState } from 'react'
import { Button, Icon } from '../../components/ui'
import {
  COURSEWARE_ACCEPT,
  IMAGE_ACCEPT,
  consumeFileInputChange,
  type SelectedImageItem,
} from '../../lib/courseMaterials'
import {
  BLACKOUT_POST_UNLOCK_GUARD_MS,
  shouldAutoExitBlackout,
} from '../../lib/recorder/blackoutLogic'
import {
  ClassroomRecorderEngine,
  MIN_FINISH_MS,
  type RecorderSnapshot,
} from '../../lib/recorder/classroomRecorder'
import {
  buildSegmentFiles,
  type RecordingSession,
} from '../../lib/recorder/recordingStore'
import { BlackoutShield } from './BlackoutShield'
import { LevelMeter } from './LevelMeter'

export interface ClassroomRecorderProps {
  resumeSession: RecordingSession | null
  pptName: string | null
  imageCount: number
  selectedImages?: readonly SelectedImageItem[]
  onSelectPpt?: (file: File | null) => string | null
  onRemovePpt?: () => void
  onSelectImages?: (files: File[]) => string | null
  onRemoveImage?: (key: string) => void
  onClose(): void
  onFinish(files: File[], sessionId: string): void
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60
  if (hours >= 1) {
    return `${hours}:${pad2(minutes)}:${pad2(seconds)}`
  }
  return `${pad2(minutes)}:${pad2(seconds)}`
}

function formatMegabytes(bytes: number): string {
  if (bytes <= 0) return '0.0'
  return Math.max(0.1, bytes / (1024 * 1024)).toFixed(1)
}

function RecorderBreathingDots({ label = '请稍候' }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5" aria-label={label}>
      <span className="breathe-dot [animation-delay:0ms]" />
      <span className="breathe-dot [animation-delay:220ms]" />
      <span className="breathe-dot [animation-delay:440ms]" />
    </span>
  )
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const nodes = container.querySelectorAll<HTMLElement>(
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), label[for], [tabindex]:not([tabindex="-1"])',
  )
  return Array.from(nodes).filter(
    (el) => el.offsetParent !== null && !el.hasAttribute('aria-hidden'),
  )
}

export default function ClassroomRecorder({
  resumeSession,
  pptName,
  imageCount,
  selectedImages = [],
  onSelectPpt,
  onRemovePpt,
  onSelectImages,
  onRemoveImage,
  onClose,
  onFinish,
}: ClassroomRecorderProps) {
  const engineRef = useRef<ClassroomRecorderEngine | null>(null)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const mainControlRef = useRef<HTMLButtonElement | null>(null)
  const blackoutEnterBtnRef = useRef<HTMLButtonElement | null>(null)
  const blackoutUnlockedAtRef = useRef(0)
  const onFinishRef = useRef(onFinish)
  const onCloseRef = useRef(onClose)
  const finishingRef = useRef(false)

  useEffect(() => {
    onFinishRef.current = onFinish
    onCloseRef.current = onClose
  })

  const [snapshot, setSnapshot] = useState<RecorderSnapshot>({
    state: 'requesting',
    session: resumeSession,
    durationMs: resumeSession?.durationMs ?? 0,
    bytes: resumeSession?.bytes ?? 0,
    wakeLockState: 'idle',
    warning: null,
    error: null,
    analyser: null,
    audioContextUnavailable: false,
    nativeKeepAlive: false,
    nativeLevel: null,
    micRoute: 'default',
    micLabel: '系统默认麦克风',
  })
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false)
  const [finishing, setFinishing] = useState(false)
  const [blackoutActive, setBlackoutActive] = useState(false)
  const [attachError, setAttachError] = useState<string | null>(null)

  const effectiveBlackout =
    blackoutActive && !shouldAutoExitBlackout(snapshot.state, finishing)

  useEffect(() => {
    const engine = new ClassroomRecorderEngine({
      onHardLimitAutoStop: (finalSession) => {
        if (finishingRef.current) return
        finishingRef.current = true
        setFinishing(true)
        setBlackoutActive(false)
        void buildSegmentFiles(finalSession)
          .then((files) => {
            if (files.length > 0) {
              onFinishRef.current(files, finalSession.id)
            } else {
              onCloseRef.current()
            }
          })
          .catch(() => {
            finishingRef.current = false
            setFinishing(false)
            onCloseRef.current()
          })
      },
    })
    engineRef.current = engine
    const unsubscribe = engine.subscribe((next) => {
      setSnapshot(next)
      if (shouldAutoExitBlackout(next.state, finishingRef.current)) {
        setBlackoutActive(false)
      }
    })
    void engine.start({ resumeSession })

    return () => {
      unsubscribe()
      engine.dispose()
      engineRef.current = null
    }
  }, [resumeSession])

  useEffect(() => {
    if (snapshot.state === 'recording' && !effectiveBlackout && mainControlRef.current) {
      mainControlRef.current.focus()
    }
  }, [snapshot.state, effectiveBlackout])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return
      if (event.ctrlKey || event.metaKey || event.altKey) return

      if (effectiveBlackout) {
        if (event.code === 'Escape') {
          event.preventDefault()
          event.stopImmediatePropagation()
          if (!event.repeat) {
            blackoutUnlockedAtRef.current = performance.now()
            setBlackoutActive(false)
          }
          return
        }
        if (event.key === 'Tab') {
          const shield = document.querySelector<HTMLElement>(
            '[data-testid="blackout-shield"]',
          )
          if (shield) {
            const focusables = getFocusableElements(shield)
            if (focusables.length > 0) {
              event.preventDefault()
              focusables[0].focus()
            }
          }
          return
        }
        event.preventDefault()
        event.stopImmediatePropagation()
        return
      }

      if (event.key === 'Tab') {
        if (dialogRef.current) {
          const focusables = getFocusableElements(dialogRef.current)
          if (focusables.length > 0) {
            const first = focusables[0]
            const last = focusables[focusables.length - 1]
            const active = document.activeElement as HTMLElement | null
            if (event.shiftKey) {
              if (!active || active === first || !dialogRef.current.contains(active)) {
                event.preventDefault()
                last.focus()
              }
            } else if (
              !active ||
              active === last ||
              !dialogRef.current.contains(active)
            ) {
              event.preventDefault()
              first.focus()
            }
          }
        }
        return
      }

      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }

      if (event.code === 'Space') {
        event.stopImmediatePropagation()
        if (confirmDiscardOpen) return
        const engine = engineRef.current
        if (!engine) return
        engine.resumeAudioContextIfNeeded()
        if (snapshot.state === 'recording') {
          event.preventDefault()
          if (!event.repeat) engine.pause()
        } else if (
          snapshot.state === 'paused' ||
          snapshot.state === 'interrupted'
        ) {
          event.preventDefault()
          if (!event.repeat) void engine.resume()
        }
        return
      }

      if (event.code === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (event.repeat) return
        if (snapshot.state === 'error') {
          onCloseRef.current()
        } else if (confirmDiscardOpen) {
          setConfirmDiscardOpen(false)
        } else if (snapshot.state === 'requesting') {
          void engineRef.current?.cancel().finally(() => onCloseRef.current())
        } else if (snapshot.state !== 'stopping' && !finishing) {
          setConfirmDiscardOpen(true)
        }
        return
      }

      // 阻断其他无修饰键快捷键穿透到底层全局监听器（不调用 preventDefault，保留原生按钮 Enter 点击）
      event.stopImmediatePropagation()
    }

    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [snapshot.state, confirmDiscardOpen, finishing, effectiveBlackout])

  const isRecording = snapshot.state === 'recording'
  const isPaused = snapshot.state === 'paused'
  const isInterrupted = snapshot.state === 'interrupted'
  const isRequesting = snapshot.state === 'requesting'
  const isStopping = snapshot.state === 'stopping' || finishing
  const isError = snapshot.state === 'error'
  const canFinish =
    !isRequesting &&
    !isStopping &&
    !isError &&
    snapshot.durationMs >= MIN_FINISH_MS

  const isWithinPostUnlockGuard = () =>
    performance.now() - blackoutUnlockedAtRef.current <
    BLACKOUT_POST_UNLOCK_GUARD_MS

  const handleEnterBlackout = () => {
    if (!isRecording || isStopping) return
    engineRef.current?.resumeAudioContextIfNeeded()
    engineRef.current?.ensureWakeLock()
    setConfirmDiscardOpen(false)
    setBlackoutActive(true)
  }

  const handleExitBlackout = () => {
    blackoutUnlockedAtRef.current = performance.now()
    setBlackoutActive(false)
  }

  const handleToggleMain = () => {
    if (isWithinPostUnlockGuard()) return
    const engine = engineRef.current
    if (!engine || isRequesting || isStopping) return
    engine.resumeAudioContextIfNeeded()
    if (isRecording) {
      engine.pause()
    } else if (isPaused || isInterrupted) {
      void engine.resume()
    }
  }

  const handleRequestDiscard = () => {
    if (isWithinPostUnlockGuard() || isStopping) return
    if (isRequesting || (snapshot.durationMs < 1000 && snapshot.bytes === 0)) {
      void engineRef.current?.cancel().finally(() => onClose())
      return
    }
    setConfirmDiscardOpen(true)
  }

  const handleConfirmDiscard = () => {
    setConfirmDiscardOpen(false)
    void engineRef.current?.cancel().finally(() => onClose())
  }

  const handleFinish = async () => {
    if (isWithinPostUnlockGuard() || !canFinish || finishingRef.current) return
    const engine = engineRef.current
    if (!engine) return
    finishingRef.current = true
    setFinishing(true)
    setBlackoutActive(false)
    setConfirmDiscardOpen(false)

    try {
      const finalSession = await engine.stop()
      if (!finalSession) {
        onClose()
        return
      }
      const files = await buildSegmentFiles(finalSession)
      if (!files.length) {
        onClose()
        return
      }
      onFinish(files, finalSession.id)
    } catch {
      finishingRef.current = false
      setFinishing(false)
    }
  }

  const handleRetry = () => {
    void engineRef.current?.start({ resumeSession })
  }

  const handleSwitchToImport = () => {
    window.setTimeout(() => {
      onClose()
    }, 0)
  }

  const handleRecorderPptChange = (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    engineRef.current?.endExternalPicker()
    const files = consumeFileInputChange(event.target)
    if (!files.length) return
    const err = onSelectPpt?.(files[0]) ?? null
    setAttachError(err)
  }

  const handleRecorderImagesChange = (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    engineRef.current?.endExternalPicker()
    const files = consumeFileInputChange(event.target)
    if (!files.length) return
    const err = onSelectImages?.(files) ?? null
    setAttachError(err)
  }

  const handleOpenExternalPicker = () => {
    setAttachError(null)
    engineRef.current?.beginExternalPicker()
  }

  const statusText = isRecording
    ? '录制中'
    : isPaused
      ? '已暂停'
      : isInterrupted
        ? '已中断'
        : isRequesting
          ? '请求权限'
          : isStopping
            ? '保存中'
            : isError
              ? '无法录制'
              : '准备中'

  const statusTextClass = isRecording
    ? 'text-fg-1'
    : isInterrupted
      ? 'text-accent'
      : isError
        ? 'text-danger'
        : 'text-fg-2'

  const mainButtonIcon = isRecording
    ? 'pause'
    : isInterrupted
      ? 'record'
      : 'play'

  const mainButtonLabel = isRecording
    ? '暂停'
    : isInterrupted
      ? '继续录制'
      : isPaused
        ? '继续'
        : '暂停'

  const micRouteBadgeText = snapshot.nativeKeepAlive
    ? snapshot.micRoute === 'builtin_mic'
      ? '手机机身麦克风收音 · 耳机可正常听音'
      : `${snapshot.micLabel || '系统默认麦克风'}收音`
    : snapshot.micRoute === 'builtin_mic'
      ? '已优先机身麦克风'
      : '系统默认麦克风收音'

  return (
    <div className="fixed inset-0 z-modal flex flex-col lg:items-center lg:justify-center lg:p-6">
      <div
        className="modal-scrim fixed inset-0 hidden lg:block"
        aria-hidden="true"
      />

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-hidden={effectiveBlackout || undefined}
        aria-labelledby="recorder-title"
        onPointerDown={() => engineRef.current?.resumeAudioContextIfNeeded()}
        className={`stage-frame workspace-backdrop relative z-10 flex h-[100dvh] w-full flex-col overflow-hidden pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] lg:h-auto lg:max-h-[90dvh] lg:max-w-md lg:rounded-lg lg:border lg:border-line-subtle lg:bg-stage lg:bg-none lg:p-8 lg:shadow-e3 ${
          isRecording && !effectiveBlackout ? 'stage-frame-active' : ''
        }`}
      >
        <header className="flex min-h-12 shrink-0 items-center justify-between gap-2 px-4 lg:px-0">
          <h2
            id="recorder-title"
            className="text-ui font-semibold text-fg-1"
          >
            课堂直录
          </h2>
          <div className="flex items-center gap-2">
            {isRecording && !isStopping && (
              <button
                ref={blackoutEnterBtnRef}
                type="button"
                data-testid="blackout-enter-btn"
                onClick={handleEnterBlackout}
                aria-label="进入省电黑屏模式"
                className="inline-flex min-h-touch min-w-touch shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-line-subtle bg-surface-2 px-3 text-meta font-medium text-fg-2 transition-colors hover:border-line hover:bg-surface-3 hover:text-fg-1 active:bg-surface-3"
              >
                <svg
                  className="h-4 w-4 shrink-0 text-accent"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M20.25 14.25A8.25 8.25 0 0 1 9.75 3.75a8.25 8.25 0 1 0 10.5 10.5Z"
                  />
                </svg>
                <span>省电黑屏</span>
              </button>
            )}
            <div
              role="status"
              aria-live="polite"
              className="inline-flex items-center gap-2 rounded-full bg-surface-2 px-3 py-1 text-meta"
            >
              <span
                className={`rec-dot ${isRecording && !effectiveBlackout ? '' : 'rec-dot-paused'}`}
                aria-hidden="true"
              />
              <span className={statusTextClass}>{statusText}</span>
            </div>
          </div>
        </header>

        {isError && snapshot.error ? (
          <div className="flex flex-1 flex-col items-center justify-center px-6 py-6 text-center lg:px-0">
            <div className="flex size-touch items-center justify-center rounded-md bg-danger-soft text-danger">
              <Icon name="alert" className="h-5 w-5" />
            </div>

            <p className="mt-4 text-read font-semibold text-fg-1">
              {snapshot.error.title}
            </p>
            <p className="mt-2 text-body text-fg-2">{snapshot.error.detail}</p>

            {snapshot.error.guides && snapshot.error.guides.length > 0 && (
              <ul className="mt-4 w-full space-y-2 rounded-md bg-surface-2 p-4 text-left text-meta text-fg-2">
                {snapshot.error.guides.map((guide) => (
                  <li key={guide} className="leading-relaxed">
                    · {guide}
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-6 flex w-full flex-col gap-2.5">
              {snapshot.error.canRetry && (
                <Button
                  variant="primary"
                  size="lg"
                  className="w-full"
                  onClick={handleRetry}
                >
                  重试
                </Button>
              )}

              <label
                htmlFor="audio-upload"
                onClick={handleSwitchToImport}
                className="inline-flex min-h-touch w-full cursor-pointer items-center justify-center gap-2 rounded-sm border border-line bg-surface-3 px-4 py-2.5 text-body font-medium text-fg-1 shadow-e1 transition-colors hover:border-line-strong active:bg-surface-2"
              >
                改为导入录音文件
              </label>

              <Button
                variant="ghost"
                size="lg"
                className="w-full"
                onClick={onClose}
              >
                返回首页
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="dark-scroll flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 py-2 lg:px-0 lg:py-6">
              <div className="my-auto flex w-full flex-col items-center">
              {isRequesting ? (
                <div className="flex flex-col items-center justify-center py-2">
                  <RecorderBreathingDots label="正在请求麦克风" />
                  <p className="mt-3 text-body text-fg-2">正在请求麦克风…</p>
                </div>
              ) : (
                <div
                  data-testid="recorder-timer"
                  className="text-timer font-medium tabular-nums text-fg-1"
                >
                  {formatDuration(snapshot.durationMs)}
                </div>
              )}

              <p className="mt-2 text-center text-meta tabular-nums text-fg-3">
                {snapshot.nativeKeepAlive
                  ? `本机已安全缓存 ${formatMegabytes(snapshot.bytes)} MB · 原生音频持续落盘`
                  : `本机已安全缓存 ${formatMegabytes(snapshot.bytes)} MB · 每 5 秒自动保存`}
              </p>

              <LevelMeter
                className="mt-8"
                analyser={snapshot.analyser}
                externalLevel={
                  snapshot.nativeKeepAlive ? snapshot.nativeLevel : null
                }
                active={isRecording && !effectiveBlackout}
                frozen={isPaused || isInterrupted || isStopping}
                fallback={
                  !snapshot.nativeKeepAlive && snapshot.audioContextUnavailable
                }
              />

              {snapshot.nativeKeepAlive ? (
                <p
                  data-testid="native-keepalive-badge"
                  className="mt-4 text-center text-meta text-accent"
                >
                  原生后台保活已开启 · 锁屏/切微信不中断
                </p>
              ) : (
                <>
                  {snapshot.wakeLockState === 'active' && (
                    <p className="mt-4 text-center text-meta text-fg-3">
                      屏幕常亮已开启
                    </p>
                  )}
                  {snapshot.wakeLockState === 'unavailable' && (
                    <p className="mt-4 text-center text-meta text-accent">
                      无法保持常亮：请勿锁屏，保持本页在前台
                    </p>
                  )}
                </>
              )}

              {!isRequesting && (
                <p
                  data-testid="recorder-mic-route-badge"
                  className={`mt-2 inline-flex items-center gap-1.5 rounded-full border border-line-subtle bg-surface-2 px-3 py-1 text-center text-meta ${
                    snapshot.micRoute === 'builtin_mic'
                      ? 'text-fg-1'
                      : 'text-fg-3'
                  }`}
                >
                  <Icon
                    name="mic"
                    className={`h-3.5 w-3.5 shrink-0 ${
                      snapshot.micRoute === 'builtin_mic'
                        ? 'text-accent'
                        : 'text-fg-3'
                    }`}
                  />
                  <span>{micRouteBadgeText}</span>
                </p>
              )}

              {snapshot.warning && (
                <div
                  role="alert"
                  className="mt-3 w-full rounded-sm bg-accent-soft px-3 py-2 text-center text-meta text-accent"
                >
                  {snapshot.warning.message}
                </div>
              )}

              <div className="mt-6 w-full space-y-2.5">
                {/* 专属永不卸载的文件选择 input：sr-only 而非 display:none，保障 Web / PWA / Android WebView 稳定唤起 */}
                <input
                  id="recorder-ppt-upload"
                  data-testid="recorder-ppt-input"
                  type="file"
                  accept={COURSEWARE_ACCEPT}
                  className="sr-only"
                  onClick={handleOpenExternalPicker}
                  onChange={handleRecorderPptChange}
                />
                <input
                  id="recorder-image-upload"
                  data-testid="recorder-image-input"
                  type="file"
                  multiple
                  accept={IMAGE_ACCEPT}
                  className="sr-only"
                  onClick={handleOpenExternalPicker}
                  onChange={handleRecorderImagesChange}
                />
                <input
                  id="recorder-camera-upload"
                  data-testid="recorder-camera-input"
                  type="file"
                  accept={IMAGE_ACCEPT}
                  capture="environment"
                  className="sr-only"
                  onClick={handleOpenExternalPicker}
                  onChange={handleRecorderImagesChange}
                />

                <div className="flex items-stretch gap-2">
                  <label
                    htmlFor="recorder-ppt-upload"
                    data-testid="recorder-ppt-trigger"
                    className="flex min-h-touch min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-sm bg-surface-2 px-3 text-ui text-fg-2 transition-colors hover:bg-surface-3 hover:text-fg-1 active:bg-surface-3"
                  >
                    <Icon name="file" className="h-4 w-4 shrink-0" />
                    <span className="truncate">
                      {pptName ? pptName : '＋ 课件 PPT/PDF'}
                    </span>
                  </label>

                  <label
                    htmlFor="recorder-image-upload"
                    data-testid="recorder-image-trigger"
                    className="flex min-h-touch min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-sm bg-surface-2 px-3 text-ui text-fg-2 transition-colors hover:bg-surface-3 hover:text-fg-1 active:bg-surface-3"
                  >
                    <Icon name="image" className="h-4 w-4 shrink-0" />
                    <span className="truncate">
                      {imageCount > 0 ? `已选 ${imageCount} 张` : '＋ 板书图片'}
                    </span>
                  </label>

                  <label
                    htmlFor="recorder-camera-upload"
                    data-testid="recorder-camera-trigger"
                    aria-label="拍照补充板书"
                    title="直接拍黑板"
                    className="flex min-h-touch min-w-touch shrink-0 cursor-pointer items-center justify-center rounded-sm bg-surface-2 px-2.5 text-fg-2 transition-colors hover:bg-surface-3 hover:text-fg-1 active:bg-surface-3"
                  >
                    <Icon name="camera" className="h-4 w-4" />
                  </label>
                </div>

                {attachError && (
                  <div
                    role="alert"
                    data-testid="recorder-attach-error"
                    className="rounded-sm bg-danger-soft px-3 py-2 text-center text-meta text-danger"
                  >
                    {attachError}
                  </div>
                )}

                {pptName && (
                  <div
                    data-testid="recorder-ppt-chip"
                    className="flex items-center justify-between gap-2 rounded-sm border border-line-subtle bg-surface-2 px-3 py-1.5 text-meta text-fg-2"
                  >
                    <span className="truncate">课件：{pptName}</span>
                    {onRemovePpt && (
                      <button
                        type="button"
                        onClick={() => {
                          setAttachError(null)
                          onRemovePpt()
                        }}
                        aria-label={`移除课件 ${pptName}`}
                        className="inline-flex min-h-touch min-w-touch shrink-0 cursor-pointer items-center justify-center rounded-xs px-2 text-meta text-fg-3 transition-colors hover:text-danger lg:min-h-0 lg:min-w-0 lg:px-1"
                      >
                        移除
                      </button>
                    )}
                  </div>
                )}

                {selectedImages.length > 0 && (
                  <div
                    data-testid="recorder-image-strip"
                    className="rounded-sm border border-line-subtle bg-surface-2 p-2"
                  >
                    <div className="mb-1.5 flex items-center justify-between text-meta text-fg-3">
                      <span>已附加板书 {selectedImages.length} 张</span>
                      <span>录完自动一并解析</span>
                    </div>
                    <div className="dark-scroll flex gap-2 overflow-x-auto pb-0.5">
                      {selectedImages.map((item) => (
                        <div
                          key={item.key}
                          className="relative h-14 w-14 shrink-0 overflow-hidden rounded-xs border border-line-subtle bg-surface-1"
                          title={item.file.name}
                        >
                          <img
                            src={item.url}
                            alt={item.file.name}
                            className="h-full w-full object-cover"
                          />
                          {onRemoveImage && (
                            <button
                              type="button"
                              onClick={() => {
                                setAttachError(null)
                                onRemoveImage(item.key)
                              }}
                              aria-label={`移除图片 ${item.file.name}`}
                              className="absolute right-0.5 top-0.5 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full bg-surface-1/90 text-meta text-fg-1 transition-colors hover:bg-danger hover:text-on-accent"
                            >
                              ×
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              </div>
            </div>

            <footer className="grid shrink-0 grid-cols-3 items-end gap-4 px-6 pb-6 pt-4 lg:px-0 lg:pb-0 lg:pt-6">
              <div className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={handleRequestDiscard}
                  disabled={isStopping}
                  aria-label="放弃录音"
                  aria-expanded={confirmDiscardOpen}
                  className="flex size-rec-side cursor-pointer items-center justify-center rounded-full bg-surface-2 text-fg-2 transition-colors hover:bg-surface-3 active:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Icon name="close" className="h-5 w-5" />
                </button>
                <span className="text-meta text-fg-3">放弃</span>
              </div>

              <div className="flex flex-col items-center gap-2">
                <button
                  ref={mainControlRef}
                  type="button"
                  onClick={handleToggleMain}
                  disabled={isRequesting || isStopping}
                  aria-label={mainButtonLabel}
                  className="flex size-rec-main cursor-pointer items-center justify-center rounded-full border border-line bg-surface-3 text-fg-1 shadow-e1 transition-colors hover:border-line-strong active:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Icon name={mainButtonIcon} className="h-6 w-6" />
                </button>
                <span className="text-meta text-fg-3">{mainButtonLabel}</span>
              </div>

              <div className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleFinish()}
                  disabled={!canFinish}
                  aria-label="完成录制"
                  className="flex size-rec-side cursor-pointer items-center justify-center rounded-full bg-accent text-on-accent transition-colors hover:bg-accent-hover active:bg-accent-press disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-fg-disabled"
                >
                  {isStopping ? (
                    <RecorderBreathingDots label="正在保存录音" />
                  ) : (
                    <Icon name="check" className="h-5 w-5" />
                  )}
                </button>
                <span className="text-meta text-fg-3">完成</span>
              </div>
            </footer>
          </>
        )}

        {confirmDiscardOpen && (
          <div className="modal-scrim absolute inset-0 z-20 flex items-end lg:items-center lg:justify-center lg:p-6">
            <div
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="discard-confirm-title"
              className="w-full rounded-t-lg bg-surface-1 p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-e3 lg:rounded-md lg:border lg:border-line lg:pb-5"
            >
              <span className="sheet-handle mb-4" aria-hidden="true" />
              <p
                id="discard-confirm-title"
                className="text-read font-semibold text-fg-1"
              >
                放弃这段 {formatDuration(snapshot.durationMs)} 的录音？
              </p>
              <p className="mt-1 text-body text-fg-2">删除后无法恢复。</p>
              <div className="mt-4 grid grid-cols-2 gap-3">
                <Button
                  variant="secondary"
                  size="lg"
                  className="w-full"
                  onClick={() => setConfirmDiscardOpen(false)}
                >
                  继续录制
                </Button>
                <Button
                  variant="danger-ghost"
                  size="lg"
                  className="w-full bg-danger-soft"
                  onClick={handleConfirmDiscard}
                >
                  放弃录音
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>

      {effectiveBlackout && (
        <BlackoutShield
          durationText={formatDuration(snapshot.durationMs)}
          cachedMbText={formatMegabytes(snapshot.bytes)}
          wakeLockActive={snapshot.wakeLockState === 'active'}
          warningMessage={snapshot.warning?.message ?? null}
          onUnlock={handleExitBlackout}
        />
      )}
    </div>
  )
}
