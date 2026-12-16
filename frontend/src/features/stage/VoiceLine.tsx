import { memo, useEffect, useState } from 'react'
import LiveCaption from '../../components/LiveCaption'
import { IconButton } from '../../components/ui'
import type { LiveState, RemedialMode, TtsStatus } from '../../lib/liveReducer'
import type { QuickFeedbackState } from '../types'

export interface VoiceLineProps {
  liveState: LiveState
  ttsStatus?: TtsStatus
  liveCaption: string
  captionProgress: number | null
  activeSentenceKeywords: string[]
  liveFocus: string
  placeholder: string
  isPreparing: boolean
  prepareLine: string
  companionRaised: boolean
  remedialMode: RemedialMode
  remedialActive: boolean
  companionFocus: string
  quickFeedback: QuickFeedbackState | null
  onCloseQuickFeedback: () => void
  onAdvanceAfterQuiz: (segmentIndex: number) => void
  onQuizStillNotUnderstood: () => void
  onOpenWrongBook: () => void
  showInterruptInput: boolean
  interruptInput: string
  onInterruptInputChange: (val: string) => void
  onSubmitInterruptQuestion: (question: string) => void
  onDismissInterrupt: () => void
  onResumeAfterInterrupt: () => void
  onInterruptClass: () => void
  liveError: string
  onReplaySegment: () => void
  onDismissError: () => void
}

const ROW =
  'relative flex min-h-15 shrink-0 items-center border-t border-line-subtle px-4 py-1.5 lg:h-19 lg:border-t-0 lg:px-8 lg:py-2'

function BreathingDots() {
  return (
    <span className="inline-flex items-center gap-1.5" aria-label="老师正在准备">
      <span className="breathe-dot [animation-delay:0ms]" />
      <span className="breathe-dot [animation-delay:220ms]" />
      <span className="breathe-dot [animation-delay:440ms]" />
    </span>
  )
}

function VoiceLine({
  liveState,
  ttsStatus = 'idle',
  liveCaption,
  captionProgress,
  activeSentenceKeywords,
  liveFocus,
  placeholder,
  isPreparing,
  prepareLine,
  companionRaised,
  remedialActive,
  companionFocus,
  quickFeedback,
  showInterruptInput,
  interruptInput,
  onInterruptInputChange,
  onSubmitInterruptQuestion,
  onDismissInterrupt,
  liveError,
  onReplaySegment,
  onDismissError,
}: VoiceLineProps) {
  const isSpeaking =
    liveState === 'playing' ||
    liveState === 'explaining' ||
    liveState === 'quiz-feedback' ||
    liveState === 'interrupting' ||
    liveState === 'resuming'

  const waitingFirstChar =
    (Boolean(quickFeedback?.streaming) && !quickFeedback?.text) ||
    (isSpeaking && !liveCaption && !isPreparing)

  const [delayedDots, setDelayedDots] = useState(false)

  useEffect(() => {
    if (!waitingFirstChar) return
    const timer = window.setTimeout(() => {
      setDelayedDots(true)
    }, 400)
    return () => {
      window.clearTimeout(timer)
      setDelayedDots(false)
    }
  }, [waitingFirstChar])

  const showDelayedDots = waitingFirstChar && delayedDots
  const speakingIndicator = (
    <span
      aria-hidden="true"
      className={`pointer-events-none absolute top-1/2 left-2 h-6 w-0.5 -translate-y-1/2 rounded-full bg-accent transition-opacity duration-300 lg:left-4 lg:h-8 ${
        isSpeaking ? 'opacity-90' : 'opacity-0'
      }`}
    />
  )

  if (showInterruptInput) {
    return (
      <div className={`${ROW} gap-2 lg:gap-3`}>
        <input
          autoFocus
          type="text"
          value={interruptInput}
          onFocus={(event) => {
            event.currentTarget.scrollIntoView({ block: 'nearest' })
          }}
          onChange={(event) => onInterruptInputChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              const question = interruptInput.trim()
              if (question) onSubmitInterruptQuestion(question)
            } else if (event.key === 'Escape') {
              event.preventDefault()
              onDismissInterrupt()
            }
          }}
          placeholder="同学，怎么啦？说“等我一下”也可以"
          className="min-h-touch min-w-0 flex-1 rounded-sm border border-line bg-surface-2 px-3 py-1.5 text-subtitle font-medium text-fg-1 placeholder:text-fg-3 focus:border-accent/60 focus:outline-none"
        />
        <IconButton
          icon="send"
          label="发送问题"
          tooltip="发送 Enter"
          disabled={!interruptInput.trim()}
          onClick={() => {
            const question = interruptInput.trim()
            if (question) onSubmitInterruptQuestion(question)
          }}
        />
        <IconButton
          icon="close"
          label="取消打断"
          tooltip="取消 Esc"
          onClick={onDismissInterrupt}
        />
      </div>
    )
  }

  if (liveError) {
    return (
      <div className="relative flex shrink-0 flex-col gap-1 border-t border-line-subtle px-4 py-2 lg:border-t-0 lg:px-8 lg:py-2">
        <div className="flex items-center justify-between gap-3 lg:gap-4" role="status">
          <p className="min-w-0 flex-1 line-clamp-2 text-meta font-medium text-danger lg:text-body">
            {liveError}
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={onReplaySegment}
              className="min-h-touch cursor-pointer rounded-xs bg-surface-2 px-2.5 text-ui font-medium text-accent transition-colors hover:text-accent-hover active:text-accent-press lg:min-h-0 lg:py-1"
            >
              重试本段
            </button>
            <IconButton
              size="sm"
              icon="close"
              label="关闭错误提示"
              onClick={onDismissError}
            />
          </div>
        </div>
        {liveCaption && (
          <LiveCaption
            sentence={liveCaption}
            progressRatio={1}
            matchedKeywords={activeSentenceKeywords}
            isActive={false}
            focusLabel={liveFocus}
            placeholder={placeholder}
          />
        )}
      </div>
    )
  }

  if (quickFeedback) {
    return (
      <div className={ROW}>
        {speakingIndicator}
        {quickFeedback.text ? (
          <p className="line-clamp-2 text-subtitle font-medium text-fg-1">
            {quickFeedback.text}
          </p>
        ) : showDelayedDots ? (
          <BreathingDots />
        ) : (
          <p className="line-clamp-2 text-subtitle font-medium text-fg-3">
            {placeholder}
          </p>
        )}
      </div>
    )
  }

  if (isPreparing) {
    return (
      <div className={ROW}>
        <p className="line-clamp-2 text-subtitle font-medium text-fg-2">
          {prepareLine || '李老师正在准备讲稿…'}
        </p>
      </div>
    )
  }

  if (companionRaised && !remedialActive) {
    return (
      <div className={ROW}>
        <p className="line-clamp-2 text-subtitle font-medium text-fg-2">
          伴读请李老师来讲讲「{companionFocus || liveFocus || '当前难点'}」
        </p>
      </div>
    )
  }

  if (liveState === 'paused') {
    return (
      <div className={ROW}>
        <p className="line-clamp-2 text-subtitle font-medium text-fg-2">
          已暂停 · 准备好了按 Enter 继续
        </p>
      </div>
    )
  }

  if (isSpeaking && !liveCaption && showDelayedDots) {
    return (
      <div className={ROW}>
        {speakingIndicator}
        <BreathingDots />
      </div>
    )
  }

  return (
    <div className={`${ROW} gap-3`}>
      {speakingIndicator}
      <div className="min-w-0 flex-1">
        <LiveCaption
          sentence={liveCaption}
          progressRatio={captionProgress}
          matchedKeywords={activeSentenceKeywords}
          isActive={isSpeaking && ttsStatus === 'playing'}
          focusLabel={liveFocus}
          placeholder={placeholder}
        />
      </div>
      {ttsStatus === 'loading' && liveCaption && (
        <span className="shrink-0 rounded-xs bg-surface-2 px-2 py-0.5 text-meta text-fg-3">
          语音加载中
        </span>
      )}
    </div>
  )
}

export default memo(VoiceLine)
