import {
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useRef,
  useState,
} from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Button, Icon, IconButton } from '../../components/ui'
import { prefetchFavoriteConfirm } from '../../lib/lazyModules'
import type { LiveState, RemedialMode } from '../../lib/liveReducer'
import { EXIT_TRANSITION, SPRINGS } from '../../styles/tokens'
import type { QuickFeedbackState, StoryboardSegment, TtsInfo } from '../types'

const COMPACT_PROGRESS_THRESHOLD = 12

export interface ActionDockProps {
  liveState: LiveState
  liveIndex: number
  liveStoryboard: StoryboardSegment[]
  captionProgress?: number | null
  isLiveBusy: boolean
  isLiveActive: boolean
  remedialActive: boolean
  remedialMode: RemedialMode
  quizVerdict?: 'correct' | 'wrong' | null
  quizChoice?: string | null
  quizCorrectAnswer?: string | null
  quickFeedback?: QuickFeedbackState | null
  showInterruptInput?: boolean
  referenceAudio: File | null
  ttsInfo: TtsInfo | null
  ttsSpeed: number
  onGoToSegment: (index: number) => void
  onUnderstood: () => void
  onNotUnderstood: () => void
  onStartClass: () => void
  onStopClass: () => void
  onInterruptClass: () => void
  onResumeAfterInterrupt?: () => void
  onDismissInterrupt?: () => void
  onPlayQuizFeedback?: (kind: 'correct' | 'guess', chosenAnswer: string) => void
  onAdvanceAfterQuiz?: (segmentIndex: number) => void
  onQuizStillNotUnderstood?: () => void
  onOpenWrongBook?: () => void
  onReferenceAudioChange: (file: File | null) => void
  onChangeTtsSpeed: (speed: number) => void
  authRequired?: boolean
  onLock?: () => void
  canFavorite?: boolean
  favoriteSaved?: boolean
  isEscalating?: boolean
  onSaveBoard?: () => void
  focusLabel?: string
  pptPage?: number | null
  onOpenCompanion?: () => void
  companionUnread?: boolean
}

function ActionDock({
  liveState,
  liveIndex,
  liveStoryboard,
  captionProgress,
  isLiveBusy,
  isLiveActive,
  remedialActive,
  remedialMode,
  quizVerdict,
  quizChoice,
  quizCorrectAnswer,
  quickFeedback,
  showInterruptInput,
  referenceAudio,
  ttsInfo,
  ttsSpeed,
  onGoToSegment,
  onUnderstood,
  onNotUnderstood,
  onStartClass,
  onStopClass,
  onInterruptClass,
  onResumeAfterInterrupt,
  onDismissInterrupt,
  onPlayQuizFeedback,
  onAdvanceAfterQuiz,
  onQuizStillNotUnderstood,
  onOpenWrongBook,
  onReferenceAudioChange,
  onChangeTtsSpeed,
  authRequired = false,
  onLock,
  canFavorite = false,
  favoriteSaved = false,
  isEscalating = false,
  onSaveBoard,
  focusLabel,
  pptPage,
  onOpenCompanion,
  companionUnread = false,
}: ActionDockProps) {
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [mobileDockOpen, setMobileDockOpen] = useState(false)
  const settingsRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLDivElement>(null)
  const mobileDockRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!settingsOpen && !moreOpen && !mobileDockOpen) return
    function handleOutside(e: MouseEvent) {
      const target = e.target as Node
      if (settingsRef.current && !settingsRef.current.contains(target)) {
        setSettingsOpen(false)
      }
      if (moreRef.current && !moreRef.current.contains(target)) {
        setMoreOpen(false)
      }
      if (mobileDockRef.current && !mobileDockRef.current.contains(target)) {
        setMobileDockOpen(false)
      }
    }
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setSettingsOpen(false)
        setMoreOpen(false)
        setMobileDockOpen(false)
      }
    }
    window.addEventListener('mousedown', handleOutside)
    window.addEventListener('keydown', handleEsc)
    return () => {
      window.removeEventListener('mousedown', handleOutside)
      window.removeEventListener('keydown', handleEsc)
    }
  }, [settingsOpen, moreOpen, mobileDockOpen])

  const activeFillPct =
    captionProgress !== null && captionProgress !== undefined
      ? Math.max(4, Math.min(100, Math.round(captionProgress * 100)))
      : liveState === 'waiting' || liveState === 'quiz' || liveState === 'ended'
        ? 100
        : 0
  const activeFillScale = activeFillPct / 100

  const isQuizWrongReady =
    liveState === 'quiz-feedback' &&
    quickFeedback?.kind === 'wrong' &&
    quickFeedback.readyToContinue

  const isQuizCorrectWaiting =
    liveState === 'quiz' && quizVerdict === 'correct'

  const isListeningLike =
    liveState === 'listening' ||
    liveState === 'thinking' ||
    liveState === 'awaiting-input' ||
    liveState === 'interrupting' ||
    Boolean(showInterruptInput)

  const renderPrimaryButton = () => {
    if (!isLiveActive) {
      const label = liveState === 'ended' ? '重新上课' : '开始上课'
      return (
        <Button key="start" variant="primary" size="md" kbd="↵" onClick={onStartClass}>
          <AnimatePresence mode="wait">
            <motion.span
              key={label}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, transition: EXIT_TRANSITION }}
            >
              {label}
            </motion.span>
          </AnimatePresence>
        </Button>
      )
    }

    // 架构红线：无论语音处于加载中、朗读中还是静默降级态，「听懂了」均立即可用
    if (liveState === 'waiting' || liveState === 'playing') {
      const label = remedialActive
        ? remedialMode === 'quiz'
          ? '继续'
          : '听懂了'
        : '听懂了'
      return (
        <Button key="understood" variant="primary" size="md" kbd="↵" onClick={onUnderstood}>
          {label}
        </Button>
      )
    }

    if (isQuizCorrectWaiting) {
      return (
        <Button
          key="quiz-correct"
          variant="primary"
          size="md"
          kbd="↵"
          onClick={() =>
            onPlayQuizFeedback?.('correct', quizChoice ?? quizCorrectAnswer ?? '')
          }
        >
          我真懂了
        </Button>
      )
    }

    if (isQuizWrongReady && quickFeedback) {
      return (
        <Button
          key="quiz-wrong-next"
          variant="primary"
          size="md"
          kbd="↵"
          onClick={() => onAdvanceAfterQuiz?.(quickFeedback.segmentIndex)}
        >
          继续
        </Button>
      )
    }

    if (liveState === 'paused' && !showInterruptInput) {
      return (
        <Button
          key="resume"
          variant="primary"
          size="md"
          kbd="↵"
          onClick={() => onResumeAfterInterrupt?.()}
        >
          继续
        </Button>
      )
    }

    return null
  }

  const primaryActionButton = renderPrimaryButton()
  const isNavLocked = isLiveBusy || isEscalating
  const totalSegments = liveStoryboard.length
  const useCompactProgress = totalSegments > COMPACT_PROGRESS_THRESHOLD
  const overallProgressScale =
    totalSegments > 0
      ? Math.max(0.02, Math.min(1, (liveIndex + activeFillScale) / totalSegments))
      : 0
  const compactPageText = `${String(liveIndex + 1).padStart(2, '0')}/${String(
    totalSegments,
  ).padStart(2, '0')}`

  const handleCompactTrackClick = (
    event: ReactMouseEvent<HTMLDivElement>,
    closeMobileSheet = false,
  ) => {
    if (isNavLocked || totalSegments <= 1) return
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const ratio = Math.max(
      0,
      Math.min(0.9999, (event.clientX - rect.left) / rect.width),
    )
    const targetIndex = Math.min(
      totalSegments - 1,
      Math.floor(ratio * totalSegments),
    )
    onGoToSegment(targetIndex)
    if (closeMobileSheet) {
      setMobileDockOpen(false)
    }
  }

  const handleCompactTrackKeyDown = (
    event: ReactKeyboardEvent<HTMLDivElement>,
  ) => {
    if (isNavLocked || totalSegments <= 1) return
    if (event.key === 'ArrowLeft' && liveIndex > 0) {
      event.preventDefault()
      event.stopPropagation()
      onGoToSegment(liveIndex - 1)
    } else if (event.key === 'ArrowRight' && liveIndex < totalSegments - 1) {
      event.preventDefault()
      event.stopPropagation()
      onGoToSegment(liveIndex + 1)
    }
  }

  const showHandRaise =
    liveState === 'playing' ||
    liveState === 'explaining' ||
    liveState === 'resuming'

  return (
    <>
      {/* 移动端（<1024px）：可折叠底部操控坞，默认只占单行底栏以让位给板书 */}
      <div
        ref={mobileDockRef}
        className="relative z-dock flex flex-col border-t border-line-subtle bg-stage lg:hidden"
      >
        {totalSegments > 0 &&
          (useCompactProgress ? (
            <div
              className="relative h-0.75 w-full overflow-hidden bg-line-subtle"
              aria-hidden="true"
            >
              <div
                className="absolute inset-0 origin-left bg-accent transition-transform duration-150 will-change-transform"
                style={{ transform: `scaleX(${overallProgressScale})` }}
              />
            </div>
          ) : (
            <div
              className="flex h-0.75 w-full gap-0.5 bg-surface-2"
              aria-hidden="true"
            >
              {liveStoryboard.map((segment, index) => {
                const isPast = index < liveIndex
                const isCurrent = index === liveIndex
                return (
                  <div
                    key={`m-top-seg-${segment.segment_id}-${index}`}
                    className="relative h-full flex-1 overflow-hidden bg-line-subtle"
                  >
                    {isPast && <div className="absolute inset-0 bg-fg-3" />}
                    {isCurrent && (
                      <div
                        className="absolute inset-0 origin-left bg-accent transition-transform duration-150 will-change-transform"
                        style={{ transform: `scaleX(${activeFillScale})` }}
                      />
                    )}
                  </div>
                )
              })}
            </div>
          ))}

        <AnimatePresence>
          {mobileDockOpen && (
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8, transition: EXIT_TRANSITION }}
              transition={SPRINGS.sheet}
              className="absolute inset-x-0 bottom-full z-drawer max-h-[68dvh] overflow-y-auto rounded-t-lg bg-surface-1 px-4 py-4 shadow-e3"
            >
              <span className="sheet-handle mb-3" aria-hidden="true" />
              <div className="space-y-4">
                {(focusLabel?.trim() || (typeof pptPage === 'number' && pptPage > 0)) && (
                  <div className="flex items-center justify-between gap-2 text-meta text-fg-3">
                    <span className="min-w-0 truncate">
                      {focusLabel?.trim() ? `当前重点 · ${focusLabel.trim()}` : '当前重点'}
                    </span>
                    {typeof pptPage === 'number' && pptPage > 0 && (
                      <span className="shrink-0 tabular-nums">PPT p.{pptPage}</span>
                    )}
                  </div>
                )}
                {liveStoryboard.length > 0 && (
                  <div>
                    <div className="mb-2 flex items-center justify-between text-meta text-fg-3">
                      <span>分段进度</span>
                      <span className="tabular-nums">
                        {String(liveIndex + 1).padStart(2, '0')} /{' '}
                        {String(liveStoryboard.length).padStart(2, '0')}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <IconButton
                        size="sm"
                        icon="chevron-left"
                        label="上一段"
                        disabled={isNavLocked || liveIndex <= 0}
                        onClick={() => onGoToSegment(liveIndex - 1)}
                      />
                      {useCompactProgress ? (
                        <div
                          role="slider"
                          tabIndex={isNavLocked ? -1 : 0}
                          aria-label="移动端分段进度"
                          aria-valuemin={1}
                          aria-valuemax={totalSegments}
                          aria-valuenow={liveIndex + 1}
                          aria-valuetext={`第 ${liveIndex + 1} 段，共 ${totalSegments} 段`}
                          onClick={(event) => handleCompactTrackClick(event, true)}
                          onKeyDown={handleCompactTrackKeyDown}
                          className={`flex min-h-touch min-w-0 flex-1 items-center ${
                            isNavLocked
                              ? 'cursor-not-allowed opacity-60'
                              : 'cursor-pointer'
                          }`}
                        >
                          <span className="relative h-1.5 w-full overflow-hidden rounded-full bg-line">
                            <span
                              className="absolute inset-0 origin-left bg-accent transition-transform duration-150 will-change-transform"
                              style={{
                                transform: `scaleX(${overallProgressScale})`,
                              }}
                            />
                          </span>
                        </div>
                      ) : (
                        <div
                          className="flex min-w-0 flex-1 items-center gap-1"
                          role="navigation"
                          aria-label="移动端分段进度"
                        >
                          {liveStoryboard.map((segment, index) => {
                            const isPast = index < liveIndex
                            const isCurrent = index === liveIndex
                            return (
                              <button
                                key={`m-seg-${segment.segment_id}-${index}`}
                                type="button"
                                onClick={() => {
                                  onGoToSegment(index)
                                  setMobileDockOpen(false)
                                }}
                                disabled={isNavLocked}
                                aria-label={`跳至第 ${index + 1} 段`}
                                className="flex min-h-touch flex-1 cursor-pointer items-center disabled:cursor-not-allowed"
                              >
                                <span className="relative h-1 w-full overflow-hidden rounded-full bg-line">
                                  {isPast && (
                                    <span className="absolute inset-0 bg-fg-3" />
                                  )}
                                  {isCurrent && (
                                    <span
                                      className="absolute inset-0 origin-left bg-accent transition-transform duration-150 will-change-transform"
                                      style={{
                                        transform: `scaleX(${activeFillScale})`,
                                      }}
                                    />
                                  )}
                                </span>
                              </button>
                            )
                          })}
                        </div>
                      )}
                      <IconButton
                        size="sm"
                        icon="chevron-right"
                        label="下一段"
                        disabled={
                          isNavLocked || liveIndex >= liveStoryboard.length - 1
                        }
                        onClick={() => onGoToSegment(liveIndex + 1)}
                      />
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  {showHandRaise && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setMobileDockOpen(false)
                        onInterruptClass()
                      }}
                    >
                      <Icon name="mic" />
                      举手打断
                    </Button>
                  )}

                  {liveState === 'waiting' && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setMobileDockOpen(false)
                        onNotUnderstood()
                      }}
                    >
                      再讲一遍
                    </Button>
                  )}

                  {isQuizCorrectWaiting && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setMobileDockOpen(false)
                        onPlayQuizFeedback?.(
                          'guess',
                          quizChoice ?? quizCorrectAnswer ?? '',
                        )
                      }}
                    >
                      蒙的
                    </Button>
                  )}

                  {isQuizWrongReady && (
                    <>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setMobileDockOpen(false)
                          onOpenWrongBook?.()
                        }}
                      >
                        错题本
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setMobileDockOpen(false)
                          onQuizStillNotUnderstood?.()
                        }}
                      >
                        还是不懂
                      </Button>
                    </>
                  )}

                  {liveState === 'paused' && !showInterruptInput && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setMobileDockOpen(false)
                        onInterruptClass()
                      }}
                    >
                      我还有问题
                    </Button>
                  )}

                  {isListeningLike && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setMobileDockOpen(false)
                        if (showInterruptInput) {
                          onDismissInterrupt?.()
                        } else {
                          onStopClass()
                        }
                      }}
                    >
                      取消
                    </Button>
                  )}

                  {isLiveActive && (
                    <Button
                      variant="danger-ghost"
                      size="sm"
                      onClick={() => {
                        setMobileDockOpen(false)
                        onStopClass()
                      }}
                    >
                      结束上课
                    </Button>
                  )}

                  {authRequired && onLock && (
                    <Button
                      variant="danger-ghost"
                      size="sm"
                      onClick={() => {
                        setMobileDockOpen(false)
                        onLock()
                      }}
                    >
                      <Icon name="lock" />
                      锁定并退出
                    </Button>
                  )}
                </div>

                <div>
                  <p className="text-meta text-fg-3">讲师语速</p>
                  <div className="mt-2 grid grid-cols-3 gap-1.5 rounded-sm bg-surface-2 p-1">
                    {[0.8, 1, 1.2].map((speedOption) => {
                      const selected = Math.abs(ttsSpeed - speedOption) < 0.05
                      return (
                        <button
                          key={`m-speed-${speedOption}`}
                          type="button"
                          onClick={() => onChangeTtsSpeed(speedOption)}
                          className={`min-h-touch cursor-pointer rounded-xs text-meta tabular-nums transition-colors active:bg-surface-3 ${
                            selected
                              ? 'bg-accent font-semibold text-on-accent'
                              : 'text-fg-2'
                          }`}
                        >
                          {speedOption.toFixed(1)}x
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-meta text-fg-3">音色</p>
                    <p className="mt-0.5 text-ui text-fg-2">
                      {ttsInfo?.display_name ?? '龙安欢'} ·{' '}
                      {ttsInfo?.model ?? 'CosyVoice'}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <label className="inline-flex min-h-touch cursor-pointer items-center gap-2 rounded-sm bg-surface-2 px-3 py-2 text-meta text-fg-2 shadow-e1 active:bg-surface-3">
                      <input
                        type="file"
                        accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.opus,.flac,.wma"
                        className="hidden"
                        onChange={(event) => {
                          onReferenceAudioChange(event.target.files?.[0] ?? null)
                          event.target.value = ''
                        }}
                      />
                      <Icon name="mic" className="text-fg-3" />
                      <span className="max-w-35 truncate">
                        {referenceAudio?.name ?? '参考音频…'}
                      </span>
                    </label>
                    {referenceAudio && (
                      <button
                        type="button"
                        onClick={() => onReferenceAudioChange(null)}
                        className="inline-flex min-h-touch min-w-touch cursor-pointer items-center justify-center rounded-sm px-2 text-meta text-danger active:bg-danger-soft"
                      >
                        移除
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="flex min-h-bar items-center justify-between gap-2 px-3 py-1.5">
          <div className="flex min-w-0 items-center gap-1">
            <IconButton
              size="sm"
              icon={mobileDockOpen ? 'chevron-down' : 'sliders'}
              label={mobileDockOpen ? '收起操控栏' : '展开操控栏与设置'}
              active={mobileDockOpen}
              onClick={() => setMobileDockOpen((prev) => !prev)}
            />
            {liveStoryboard.length > 0 && (
              <span className="shrink-0 text-meta tabular-nums text-fg-3">
                {String(liveIndex + 1).padStart(2, '0')}/
                {String(liveStoryboard.length).padStart(2, '0')}
              </span>
            )}
            <IconButton
              size="sm"
              icon={favoriteSaved ? 'bookmark-filled' : 'bookmark'}
              label={favoriteSaved ? '已收藏当前板书' : '收藏当前板书'}
              active={favoriteSaved}
              disabled={!canFavorite || isEscalating}
              onMouseEnter={prefetchFavoriteConfirm}
              onFocus={prefetchFavoriteConfirm}
              onClick={() => onSaveBoard?.()}
            />
            <IconButton
              size="sm"
              icon="chat"
              label="打开伴读对话"
              badgeDot={companionUnread}
              onClick={() => onOpenCompanion?.()}
            />
            {liveState === 'quiz' && !quizVerdict && (
              <span className="truncate text-meta text-fg-3">· 点击作答</span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {showHandRaise && primaryActionButton && (
              <IconButton
                size="sm"
                icon="mic"
                label="举手打断"
                onClick={onInterruptClass}
              />
            )}
            {primaryActionButton ? (
              primaryActionButton
            ) : showHandRaise ? (
              <Button variant="secondary" size="md" onClick={onInterruptClass}>
                <Icon name="mic" />
                举手
              </Button>
            ) : isListeningLike ? (
              <Button
                variant="secondary"
                size="md"
                onClick={() => {
                  if (showInterruptInput) {
                    onDismissInterrupt?.()
                  } else {
                    onStopClass()
                  }
                }}
              >
                取消
              </Button>
            ) : null}
          </div>
        </div>
      </div>

      {/* 桌面端（>=1024px）：保持完整 64px 单行操控坞 */}
      <div className="relative z-dock hidden h-16 shrink-0 items-center justify-between gap-4 border-t border-line-subtle px-6 lg:flex">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <div ref={settingsRef} className="relative shrink-0">
          <IconButton
            icon="settings"
            label="语音与语速设置"
            tooltip="语音与语速"
            active={settingsOpen}
            onClick={() => setSettingsOpen((prev) => !prev)}
          />

          <AnimatePresence>
            {settingsOpen && (
              <motion.div
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 4, transition: EXIT_TRANSITION }}
                transition={SPRINGS.ui}
                className="absolute bottom-full left-0 z-modal mb-2 w-72 rounded-md bg-surface-3 p-4 shadow-e3"
              >
                <div className="space-y-4">
                  <div>
                    <p className="text-meta text-fg-3">讲师语速</p>
                    <div className="mt-2 grid grid-cols-3 gap-1.5 rounded-sm bg-surface-2 p-1">
                      {[0.8, 1, 1.2].map((speedOption) => {
                        const selected = Math.abs(ttsSpeed - speedOption) < 0.05
                        return (
                          <button
                            key={`speed-${speedOption}`}
                            type="button"
                            onClick={() => onChangeTtsSpeed(speedOption)}
                            className={`cursor-pointer rounded-xs py-1 text-meta tabular-nums transition-colors ${
                              selected
                                ? 'bg-accent font-semibold text-on-accent'
                                : 'text-fg-2 hover:text-fg-1'
                            }`}
                          >
                            {speedOption.toFixed(1)}x
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  <div>
                    <p className="text-meta text-fg-3">音色</p>
                    <p className="mt-1 text-ui text-fg-2">
                      {ttsInfo?.display_name ?? '龙安欢'} ·{' '}
                      {ttsInfo?.model ?? 'CosyVoice'}
                    </p>
                  </div>

                  <div>
                    <p className="text-meta text-fg-3">参考音频（预留）</p>
                    <div className="mt-2 flex items-center gap-2">
                      <label className="inline-flex flex-1 cursor-pointer items-center gap-2 truncate rounded-sm bg-surface-2 px-3 py-1.5 text-meta text-fg-2 shadow-e1 transition-colors hover:bg-surface-1 hover:text-fg-1">
                        <input
                          type="file"
                          accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.opus,.flac,.wma"
                          className="hidden"
                          onChange={(event) => {
                            onReferenceAudioChange(event.target.files?.[0] ?? null)
                            event.target.value = ''
                          }}
                        />
                        <Icon name="mic" className="text-fg-3" />
                        <span className="truncate">
                          {referenceAudio?.name ?? '选择参考音频…'}
                        </span>
                      </label>
                      {referenceAudio && (
                        <button
                          type="button"
                          onClick={() => onReferenceAudioChange(null)}
                          className="cursor-pointer text-meta text-danger hover:underline"
                        >
                          移除
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {totalSegments > 0 &&
          (useCompactProgress ? (
            <div
              className="flex min-w-0 flex-1 items-center gap-2"
              role="navigation"
              aria-label="课程分段进度"
            >
              <IconButton
                size="sm"
                icon="chevron-left"
                label="上一段"
                disabled={isNavLocked || liveIndex <= 0}
                onClick={() => onGoToSegment(liveIndex - 1)}
              />
              <div
                role="slider"
                tabIndex={isNavLocked ? -1 : 0}
                aria-label="课程分段进度"
                aria-valuemin={1}
                aria-valuemax={totalSegments}
                aria-valuenow={liveIndex + 1}
                aria-valuetext={`第 ${liveIndex + 1} 段，共 ${totalSegments} 段`}
                onClick={(event) => handleCompactTrackClick(event)}
                onKeyDown={handleCompactTrackKeyDown}
                className={`flex h-5 min-w-0 flex-1 items-center ${
                  isNavLocked
                    ? 'cursor-not-allowed opacity-60'
                    : 'cursor-pointer'
                }`}
              >
                <span className="relative h-1.5 w-full overflow-hidden rounded-full bg-line">
                  <span
                    className="absolute inset-0 origin-left bg-accent transition-transform duration-150 will-change-transform"
                    style={{ transform: `scaleX(${overallProgressScale})` }}
                  />
                </span>
              </div>
              <IconButton
                size="sm"
                icon="chevron-right"
                label="下一段"
                disabled={isNavLocked || liveIndex >= totalSegments - 1}
                onClick={() => onGoToSegment(liveIndex + 1)}
              />
              <span className="shrink-0 text-meta tabular-nums text-fg-3">
                {compactPageText}
              </span>
            </div>
          ) : (
            <div
              className="flex min-w-0 flex-1 items-center gap-1"
              role="navigation"
              aria-label="课程分段进度"
            >
              {liveStoryboard.map((segment, index) => {
                const isPast = index < liveIndex
                const isCurrent = index === liveIndex
                return (
                  <button
                    key={`seg-bar-${segment.segment_id}-${index}`}
                    type="button"
                    onClick={() => onGoToSegment(index)}
                    disabled={isNavLocked}
                    aria-label={`跳至第 ${index + 1} 段`}
                    title={`第 ${index + 1} 段`}
                    className="group relative flex h-5 flex-1 cursor-pointer items-center disabled:cursor-not-allowed"
                  >
                    <span className="relative h-0.75 w-full overflow-hidden rounded-full bg-line">
                      {isPast && (
                        <span className="absolute inset-0 bg-fg-3 transition-colors group-hover:bg-fg-2" />
                      )}
                      {isCurrent && (
                        <span
                          className="absolute inset-0 origin-left bg-accent transition-transform duration-150 will-change-transform"
                          style={{ transform: `scaleX(${activeFillScale})` }}
                        />
                      )}
                    </span>
                  </button>
                )
              })}
            </div>
          ))}
      </div>

      <motion.div
        layout
        transition={SPRINGS.ui}
        className="flex shrink-0 items-center gap-2"
      >
        {(liveState === 'playing' ||
          liveState === 'explaining' ||
          liveState === 'resuming') && (
          <Button
            variant="ghost"
            size="md"
            kbd="Space"
            onClick={onInterruptClass}
          >
            <Icon name="mic" />
            举手
          </Button>
        )}

        {liveState === 'waiting' && (
          <Button variant="ghost" size="md" kbd="R" onClick={onNotUnderstood}>
            再讲一遍
          </Button>
        )}

        {liveState === 'quiz' && !quizVerdict && (
          <span className="px-2 text-ui text-fg-3">A–D 作答</span>
        )}

        {isQuizCorrectWaiting && (
          <Button
            variant="ghost"
            size="md"
            kbd="G"
            onClick={() =>
              onPlayQuizFeedback?.('guess', quizChoice ?? quizCorrectAnswer ?? '')
            }
          >
            蒙的
          </Button>
        )}

        {isQuizWrongReady && (
          <>
            <button
              type="button"
              onClick={() => onOpenWrongBook?.()}
              className="cursor-pointer px-2 text-ui text-fg-3 transition-colors hover:text-fg-1"
            >
              错题本
            </button>
            <Button
              variant="ghost"
              size="md"
              kbd="R"
              onClick={() => onQuizStillNotUnderstood?.()}
            >
              还是不懂
            </Button>
          </>
        )}

        {liveState === 'paused' && !showInterruptInput && (
          <Button variant="ghost" size="md" onClick={onInterruptClass}>
            我还有问题
          </Button>
        )}

        {isListeningLike && (
          <Button
            variant="ghost"
            size="md"
            kbd="Esc"
            onClick={() => {
              if (showInterruptInput) {
                onDismissInterrupt?.()
              } else {
                onStopClass()
              }
            }}
          >
            取消
          </Button>
        )}

        {isLiveActive && (
          <div ref={moreRef} className="relative">
            <IconButton
              icon="more"
              label="课堂更多操作"
              active={moreOpen}
              onClick={() => setMoreOpen((prev) => !prev)}
            />
            <AnimatePresence>
              {moreOpen && (
                <motion.div
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 4, transition: EXIT_TRANSITION }}
                  transition={SPRINGS.ui}
                  className="absolute bottom-full right-0 z-modal mb-2 w-36 rounded-md bg-surface-3 p-1 shadow-e3"
                >
                  <Button
                    variant="danger-ghost"
                    size="sm"
                    className="w-full justify-start"
                    onClick={() => {
                      setMoreOpen(false)
                      onStopClass()
                    }}
                  >
                    结束上课
                  </Button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}

        {renderPrimaryButton()}
      </motion.div>
    </div>
    </>
  )
}

export default memo(ActionDock)
