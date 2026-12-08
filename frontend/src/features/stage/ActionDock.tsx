import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Button, Icon, IconButton } from '../../components/ui'
import type { LiveState, RemedialMode } from '../../lib/liveReducer'
import { EXIT_TRANSITION, SPRINGS } from '../../styles/tokens'
import type { QuickFeedbackState, StoryboardSegment, TtsInfo } from '../types'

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
}

export default function ActionDock({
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
}: ActionDockProps) {
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const settingsRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!settingsOpen && !moreOpen) return
    function handleOutside(e: MouseEvent) {
      const target = e.target as Node
      if (settingsRef.current && !settingsRef.current.contains(target)) {
        setSettingsOpen(false)
      }
      if (moreRef.current && !moreRef.current.contains(target)) {
        setMoreOpen(false)
      }
    }
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setSettingsOpen(false)
        setMoreOpen(false)
      }
    }
    window.addEventListener('mousedown', handleOutside)
    window.addEventListener('keydown', handleEsc)
    return () => {
      window.removeEventListener('mousedown', handleOutside)
      window.removeEventListener('keydown', handleEsc)
    }
  }, [settingsOpen, moreOpen])

  const activeFillPct =
    captionProgress !== null && captionProgress !== undefined
      ? Math.max(4, Math.min(100, Math.round(captionProgress * 100)))
      : liveState === 'waiting' || liveState === 'quiz' || liveState === 'ended'
        ? 100
        : 0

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

    if (liveState === 'waiting') {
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

  return (
    <div className="relative z-dock flex h-16 shrink-0 items-center justify-between gap-4 border-t border-line-subtle px-6">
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

        {liveStoryboard.length > 0 && (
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
                  disabled={isLiveBusy}
                  aria-label={`跳至第 ${index + 1} 段`}
                  title={`第 ${index + 1} 段`}
                  className="group relative flex h-5 flex-1 cursor-pointer items-center disabled:cursor-not-allowed"
                >
                  <span className="relative h-[3px] w-full overflow-hidden rounded-full bg-line">
                    {isPast && (
                      <span className="absolute inset-0 bg-fg-3 transition-colors group-hover:bg-fg-2" />
                    )}
                    {isCurrent && (
                      <span
                        className="absolute inset-y-0 left-0 bg-accent transition-[width] duration-150"
                        style={{ width: `${activeFillPct}%` }}
                      />
                    )}
                  </span>
                </button>
              )
            })}
          </div>
        )}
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
  )
}
