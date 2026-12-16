import {
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { motion } from 'motion/react'
import ChalkBoard from '../../components/ChalkBoard'
import DynamicBoard, { type BoardTrigger } from '../../components/DynamicBoard'
import { BoardSuspenseFallback, Icon } from '../../components/ui'
import { loadLectureBoard } from '../../lib/lazyModules'
import type {
  LiveState,
  RemedialMode,
  RemedialSegment,
  TtsStatus,
} from '../../lib/liveReducer'
import { SPRINGS, STAGE_EXIT_TRANSITION } from '../../styles/tokens'
import type {
  QuickFeedbackState,
  QuizInlineRenderer,
  StoryboardQuiz,
  StoryboardSegment,
  StoryboardStep,
  TtsInfo,
} from '../types'
import ActionDock from './ActionDock'
import QuizSheet from './QuizSheet'
import StageMeta from './StageMeta'
import VoiceLine from './VoiceLine'

const LectureBoard = lazy(loadLectureBoard)

export interface StageProps {
  subject: string
  liveState: LiveState
  ttsStatus?: TtsStatus
  liveIndex: number
  liveStepIndex: number
  totalSteps: number
  liveStoryboard: StoryboardSegment[]
  activeLiveSegment?: StoryboardSegment
  activeStep?: StoryboardStep
  activeQuiz: StoryboardQuiz | null
  liveCaption: string
  captionProgress: number | null
  triggeredBeatIds: string[]
  triggeredKeywordMap: Record<string, string>
  activeBeatId: string | null
  activeSentenceKeywords: string[]
  liveError: string
  liveFocus: string
  liveHighlightLines: number[]
  boardTrigger: BoardTrigger | null
  isPreparing: boolean
  prepareLine: string
  showInterruptInput: boolean
  interruptInput: string
  quizChoice: string | null
  quizVerdict: 'correct' | 'wrong' | null
  isEscalating: boolean
  companionRaised: boolean
  companionFocus: string
  remedialBoard: RemedialSegment | null
  remedialActive: boolean
  remedialKey: number
  remedialMode: RemedialMode
  quickFeedback: QuickFeedbackState | null
  canFavorite: boolean
  favoriteSaved: boolean
  isLiveBusy: boolean
  isLiveActive: boolean
  referenceAudio: File | null
  ttsInfo: TtsInfo | null
  ttsSpeed: number
  splitFirstSentence: (text: string) => string
  renderQuizInlineText: QuizInlineRenderer
  onBoardAnimationComplete: (triggerKey: number) => void
  onSaveBoard: () => void
  onGoToSegment: (index: number) => void
  onCloseQuickFeedback: () => void
  onAdvanceAfterQuiz: (segmentIndex: number) => void
  onQuizStillNotUnderstood: () => void
  onOpenWrongBook: () => void
  onInterruptInputChange: (val: string) => void
  onSubmitInterruptQuestion: (question: string) => void
  onDismissInterrupt: () => void
  onResumeAfterInterrupt: () => void
  onInterruptClass: () => void
  onReplaySegment: () => void
  onDismissError: () => void
  onQuizSelect: (letter: string) => void
  onPlayQuizFeedback: (kind: 'correct' | 'guess', chosenAnswer: string) => void
  onUnderstood: () => void
  onNotUnderstood: () => void
  onStartClass: () => void
  onStopClass: () => void
  onReferenceAudioChange: (file: File | null) => void
  onChangeTtsSpeed: (speed: number) => void
  dimmedByDrawer?: boolean
  authRequired?: boolean
  onLock?: () => void
  onOpenCompanion?: () => void
  companionUnread?: boolean
}

interface BoardSnapshot {
  key: string
  kind: 'chalk' | 'dynamic' | 'lecture'
  segmentIndex: number
  remedialBoard: RemedialSegment | null
  remedialActive: boolean
  segment?: StoryboardSegment
  triggeredBeatIds: string[]
  triggeredKeywordMap: Record<string, string>
  activeBeatId: string | null
  highlightLines: number[]
}

const MODAL_DIALOG_SELECTOR =
  '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]'

function hasVisibleModalDialog(): boolean {
  if (typeof document === 'undefined') return false
  const dialogs = document.querySelectorAll<HTMLElement>(MODAL_DIALOG_SELECTOR)
  for (const dialog of dialogs) {
    if (dialog.hidden || dialog.closest('[hidden], [aria-hidden="true"]')) {
      continue
    }
    const style = window.getComputedStyle(dialog)
    if (style.display === 'none' || style.visibility === 'hidden') continue
    const rect = dialog.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) return true
  }
  return false
}

function Stage({
  subject,
  liveState,
  ttsStatus = 'idle',
  liveIndex,
  liveStoryboard,
  activeLiveSegment,
  activeStep,
  activeQuiz,
  liveCaption,
  captionProgress,
  triggeredBeatIds,
  triggeredKeywordMap,
  activeBeatId,
  activeSentenceKeywords,
  liveError,
  liveFocus,
  liveHighlightLines,
  boardTrigger,
  isPreparing,
  prepareLine,
  showInterruptInput,
  interruptInput,
  quizChoice,
  quizVerdict,
  isEscalating,
  companionRaised,
  companionFocus,
  remedialBoard,
  remedialActive,
  remedialKey,
  remedialMode,
  quickFeedback,
  canFavorite,
  favoriteSaved,
  isLiveBusy,
  isLiveActive,
  referenceAudio,
  ttsInfo,
  ttsSpeed,
  splitFirstSentence,
  renderQuizInlineText,
  onBoardAnimationComplete,
  onSaveBoard,
  onGoToSegment,
  onCloseQuickFeedback,
  onAdvanceAfterQuiz,
  onQuizStillNotUnderstood,
  onOpenWrongBook,
  onInterruptInputChange,
  onSubmitInterruptQuestion,
  onDismissInterrupt,
  onResumeAfterInterrupt,
  onInterruptClass,
  onReplaySegment,
  onDismissError,
  onQuizSelect,
  onPlayQuizFeedback,
  onUnderstood,
  onNotUnderstood,
  onStartClass,
  onStopClass,
  onReferenceAudioChange,
  onChangeTtsSpeed,
  dimmedByDrawer = false,
  authRequired = false,
  onLock,
  onOpenCompanion,
  companionUnread = false,
}: StageProps) {
  const boardIsActive =
    liveState === 'playing' ||
    liveState === 'explaining' ||
    liveState === 'interrupting' ||
    liveState === 'resuming'

  const currentBoardKind: BoardSnapshot['kind'] =
    remedialActive && remedialBoard
      ? remedialBoard.beats && remedialBoard.beats.length > 0
        ? 'chalk'
        : 'dynamic'
      : activeLiveSegment?.beats && activeLiveSegment.beats.length > 0
        ? 'chalk'
        : activeLiveSegment?.html_code
          ? 'dynamic'
          : 'lecture'

  const currentBoardKey =
    remedialActive && remedialBoard
      ? `remedial-${currentBoardKind}-${remedialKey}`
      : `${currentBoardKind}-${liveIndex}`

  const [readyKey, setReadyKey] = useState<string>(() =>
    currentBoardKind === 'dynamic' ? '' : currentBoardKey,
  )
  const [exitingBoard, setExitingBoard] = useState<BoardSnapshot | null>(null)
  const prevSnapshotRef = useRef<BoardSnapshot>({
    key: currentBoardKey,
    kind: currentBoardKind,
    segmentIndex: liveIndex,
    remedialBoard,
    remedialActive,
    segment: activeLiveSegment,
    triggeredBeatIds,
    triggeredKeywordMap,
    activeBeatId,
    highlightLines: liveHighlightLines,
  })

  const currentIsReady =
    currentBoardKind !== 'dynamic' || readyKey === currentBoardKey

  useEffect(() => {
    const prev = prevSnapshotRef.current
    if (prev.key !== currentBoardKey) {
      setExitingBoard(prev)
      if (currentBoardKind !== 'dynamic') {
        setReadyKey(currentBoardKey)
      }
    }
    prevSnapshotRef.current = {
      key: currentBoardKey,
      kind: currentBoardKind,
      segmentIndex: liveIndex,
      remedialBoard,
      remedialActive,
      segment: activeLiveSegment,
      triggeredBeatIds,
      triggeredKeywordMap,
      activeBeatId,
      highlightLines: liveHighlightLines,
    }
  }, [
    currentBoardKey,
    currentBoardKind,
    liveIndex,
    remedialBoard,
    remedialActive,
    activeLiveSegment,
    triggeredBeatIds,
    triggeredKeywordMap,
    activeBeatId,
    liveHighlightLines,
  ])

  // DynamicBoard 就绪兜底（防止极端 malformed HTML 阻塞门控，严格 < 1000ms）
  useEffect(() => {
    if (currentBoardKind !== 'dynamic' || currentIsReady) return
    const timer = window.setTimeout(() => {
      setReadyKey(currentBoardKey)
    }, 650)
    return () => window.clearTimeout(timer)
  }, [currentBoardKind, currentBoardKey, currentIsReady])

  const handleCurrentDynamicReady = useCallback(() => {
    setReadyKey(currentBoardKey)
  }, [currentBoardKey])

  // 清除已完成退场的旧板书槽
  useEffect(() => {
    if (!exitingBoard || !currentIsReady) return
    const timer = window.setTimeout(() => {
      setExitingBoard(null)
    }, 280)
    return () => window.clearTimeout(timer)
  }, [exitingBoard, currentIsReady])

  const isNavLocked = isLiveBusy || isEscalating

  // 左右键盘翻段（不干扰 waiting 状态下 App 的 ArrowRight 语义）
  useEffect(() => {
    function handleArrowNav(e: KeyboardEvent) {
      if (hasVisibleModalDialog()) return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }
      if (isNavLocked) return
      if (e.code === 'ArrowLeft' && liveIndex > 0) {
        e.preventDefault()
        onGoToSegment(liveIndex - 1)
      } else if (
        e.code === 'ArrowRight' &&
        liveState !== 'waiting' &&
        liveIndex < liveStoryboard.length - 1
      ) {
        e.preventDefault()
        onGoToSegment(liveIndex + 1)
      }
    }
    window.addEventListener('keydown', handleArrowNav)
    return () => window.removeEventListener('keydown', handleArrowNav)
  }, [isNavLocked, liveIndex, liveState, liveStoryboard.length, onGoToSegment])

  const isQuizOverlayVisible =
    (liveState === 'quiz' || liveState === 'quiz-feedback') &&
    Boolean(activeQuiz)

  const boardDimmed = isQuizOverlayVisible || isEscalating

  const activeSpeechText = activeStep?.speech_text
  const voicePlaceholder = useMemo(
    () =>
      activeSpeechText
        ? splitFirstSentence(activeSpeechText)
        : '点击「开始上课」，老师会边讲边凭关键词书写黑板',
    [activeSpeechText, splitFirstSentence],
  )

  const renderExitingBoard = (snap: BoardSnapshot) => {
    if (snap.kind === 'chalk') {
      const beats =
        snap.remedialActive && snap.remedialBoard?.beats
          ? snap.remedialBoard.beats
          : (snap.segment?.beats ?? [])
      return (
        <ChalkBoard
          beats={beats}
          triggeredIds={snap.triggeredBeatIds}
          triggeredKeywordMap={snap.triggeredKeywordMap}
          activeBeatId={snap.activeBeatId}
          segmentIndex={snap.segmentIndex}
          isActive={false}
          fill
          headless
        />
      )
    }

    if (snap.kind === 'dynamic') {
      const html =
        snap.remedialActive && snap.remedialBoard
          ? snap.remedialBoard.html_code
          : (snap.segment?.html_code ?? '')
      const fallback =
        snap.remedialActive && snap.remedialBoard
          ? snap.remedialBoard.speech_intro
          : snap.segment?.speech_intro
      const defaultTrig =
        snap.remedialActive && snap.remedialBoard
          ? snap.remedialBoard.animation_trigger || 'reveal-remedial'
          : snap.segment?.animation_trigger || 'reveal-1'
      // 严禁传 trigger 与 onAnimationComplete，避免二次触发回调
      return (
        <DynamicBoard
          htmlCode={html}
          trigger={null}
          defaultTrigger={defaultTrig}
          segmentIndex={snap.segmentIndex}
          highlightLines={snap.segment?.highlight_lines}
          fallbackText={fallback}
          isActive={false}
          fill
          headless
        />
      )
    }

    return (
      <Suspense fallback={<BoardSuspenseFallback />}>
        <LectureBoard
          content={snap.segment?.board_content ?? ''}
          segmentIndex={snap.segmentIndex}
          highlightLines={snap.highlightLines}
          isActive={false}
          fill
          headless
        />
      </Suspense>
    )
  }

  return (
    <div
      className={`stage-canvas-surface stage-frame relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-none shadow-none transition-opacity duration-300 lg:rounded-lg lg:shadow-e2 ${
        boardIsActive ? 'stage-frame-active' : ''
      } ${dimmedByDrawer ? 'opacity-70' : 'opacity-100'}`}
    >
      <div className="relative mx-auto flex min-h-0 w-full max-w-360 flex-1 flex-col">
        <StageMeta
          subject={subject}
          liveIndex={liveIndex}
          totalSegments={liveStoryboard.length}
          remedialActive={remedialActive}
          companionFocus={companionFocus}
          focusLabel={liveFocus}
          pptPage={activeLiveSegment?.ppt_page}
          canFavorite={canFavorite}
          isEscalating={isEscalating}
          favoriteSaved={favoriteSaved}
          onSaveBoard={onSaveBoard}
        />

        <div className="relative min-h-0 flex-1 overflow-hidden lg:min-h-90">
          <motion.div
            animate={{
              opacity: boardDimmed ? 0.4 : 1,
              scale: boardDimmed ? 0.98 : 1,
            }}
            transition={SPRINGS.ui}
            className="relative h-full w-full overflow-hidden"
          >
            {exitingBoard && (
              <motion.div
                key={`exit-${exitingBoard.key}`}
                initial={{ x: 0, opacity: 1 }}
                animate={
                  currentIsReady ? { x: -24, opacity: 0 } : { x: 0, opacity: 1 }
                }
                transition={STAGE_EXIT_TRANSITION}
                className="pointer-events-none absolute inset-0"
              >
                {renderExitingBoard(exitingBoard)}
              </motion.div>
            )}

            <motion.div
              key={`enter-${currentBoardKey}`}
              initial={
                exitingBoard
                  ? { x: 24, scale: 0.985, opacity: 0 }
                  : { x: 0, scale: 1, opacity: 1 }
              }
              animate={
                currentIsReady
                  ? { x: 0, scale: 1, opacity: 1 }
                  : { x: 24, scale: 0.985, opacity: 0 }
              }
              transition={SPRINGS.stage}
              className="relative h-full w-full"
            >
              {remedialActive && remedialBoard ? (
                remedialBoard.beats && remedialBoard.beats.length > 0 ? (
                  <ChalkBoard
                    beats={remedialBoard.beats}
                    triggeredIds={triggeredBeatIds}
                    triggeredKeywordMap={triggeredKeywordMap}
                    activeBeatId={activeBeatId}
                    segmentIndex={liveIndex}
                    isActive={boardIsActive}
                    fill
                    headless
                  />
                ) : (
                  <DynamicBoard
                    htmlCode={remedialBoard.html_code}
                    trigger={boardTrigger}
                    defaultTrigger={remedialBoard.animation_trigger || 'reveal-remedial'}
                    segmentIndex={liveIndex}
                    fallbackText={remedialBoard.speech_intro}
                    onReady={handleCurrentDynamicReady}
                    onAnimationComplete={onBoardAnimationComplete}
                    isActive={boardIsActive}
                    fill
                    headless
                  />
                )
              ) : activeLiveSegment?.beats &&
                activeLiveSegment.beats.length > 0 ? (
                <ChalkBoard
                  beats={activeLiveSegment.beats}
                  triggeredIds={triggeredBeatIds}
                  triggeredKeywordMap={triggeredKeywordMap}
                  activeBeatId={activeBeatId}
                  segmentIndex={liveIndex}
                  pptPage={activeLiveSegment.ppt_page}
                  isActive={boardIsActive}
                  fill
                  headless
                />
              ) : activeLiveSegment?.html_code ? (
                <DynamicBoard
                  htmlCode={activeLiveSegment.html_code}
                  trigger={boardTrigger}
                  defaultTrigger={activeLiveSegment.animation_trigger || 'reveal-1'}
                  segmentIndex={liveIndex}
                  pptPage={activeLiveSegment.ppt_page}
                  highlightLines={activeLiveSegment.highlight_lines}
                  fallbackText={activeLiveSegment.speech_intro}
                  onReady={handleCurrentDynamicReady}
                  onAnimationComplete={onBoardAnimationComplete}
                  isActive={boardIsActive}
                  fill
                  headless
                />
              ) : (
                <Suspense fallback={<BoardSuspenseFallback />}>
                  <LectureBoard
                    content={activeLiveSegment?.board_content ?? ''}
                    segmentIndex={liveIndex}
                    highlightLines={liveHighlightLines}
                    isActive={boardIsActive}
                    fill
                    headless
                  />
                </Suspense>
              )}
            </motion.div>

            {isPreparing && (
              <div className="stage-canvas-surface absolute inset-0 z-10 flex flex-col justify-center gap-4 px-10">
                <div className="chalk-skeleton-bar w-[55%]" />
                <div className="chalk-skeleton-bar w-[80%]" />
                <div className="chalk-skeleton-bar w-[72%]" />
                <div className="chalk-skeleton-bar w-[45%]" />
              </div>
            )}
          </motion.div>

          {/* 左右边缘 48px 隐形翻页热区（桌面端） */}
          {!isQuizOverlayVisible && liveIndex > 0 && (
            <button
              type="button"
              disabled={isNavLocked}
              onClick={() => onGoToSegment(liveIndex - 1)}
              aria-label="上一页分镜"
              className="group absolute inset-y-0 left-0 z-dock hidden w-12 cursor-pointer items-center justify-center bg-transparent text-fg-3 opacity-0 transition-opacity duration-150 hover:opacity-100 disabled:pointer-events-none lg:flex"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-3/80">
                <Icon name="chevron-left" />
              </span>
            </button>
          )}

          {!isQuizOverlayVisible && liveIndex < liveStoryboard.length - 1 && (
            <button
              type="button"
              disabled={isNavLocked}
              onClick={() => onGoToSegment(liveIndex + 1)}
              aria-label="下一页分镜"
              className="group absolute inset-y-0 right-0 z-dock hidden w-12 cursor-pointer items-center justify-center bg-transparent text-fg-3 opacity-0 transition-opacity duration-150 hover:opacity-100 disabled:pointer-events-none lg:flex"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-3/80">
                <Icon name="chevron-right" />
              </span>
            </button>
          )}

          <QuizSheet
            liveState={liveState}
            activeQuiz={activeQuiz}
            quizChoice={quizChoice}
            quizVerdict={quizVerdict}
            renderInlineText={renderQuizInlineText}
            onSelect={onQuizSelect}
            onPlayFeedback={onPlayQuizFeedback}
          />
        </div>

        <VoiceLine
          liveState={liveState}
          ttsStatus={ttsStatus}
          liveCaption={liveCaption}
          captionProgress={captionProgress}
          activeSentenceKeywords={activeSentenceKeywords}
          liveFocus={liveFocus}
          placeholder={voicePlaceholder}
          isPreparing={isPreparing}
          prepareLine={prepareLine}
          companionRaised={companionRaised}
          remedialMode={remedialMode}
          remedialActive={remedialActive}
          companionFocus={companionFocus}
          quickFeedback={quickFeedback}
          onCloseQuickFeedback={onCloseQuickFeedback}
          onAdvanceAfterQuiz={onAdvanceAfterQuiz}
          onQuizStillNotUnderstood={onQuizStillNotUnderstood}
          onOpenWrongBook={onOpenWrongBook}
          showInterruptInput={showInterruptInput}
          interruptInput={interruptInput}
          onInterruptInputChange={onInterruptInputChange}
          onSubmitInterruptQuestion={onSubmitInterruptQuestion}
          onDismissInterrupt={onDismissInterrupt}
          onResumeAfterInterrupt={onResumeAfterInterrupt}
          onInterruptClass={onInterruptClass}
          liveError={liveError}
          onReplaySegment={onReplaySegment}
          onDismissError={onDismissError}
        />

        <ActionDock
          liveState={liveState}
          liveIndex={liveIndex}
          liveStoryboard={liveStoryboard}
          captionProgress={captionProgress}
          isLiveBusy={isLiveBusy}
          isLiveActive={isLiveActive}
          remedialActive={remedialActive}
          remedialMode={remedialMode}
          quizVerdict={quizVerdict}
          quizChoice={quizChoice}
          quizCorrectAnswer={activeQuiz?.correct_answer ?? null}
          quickFeedback={quickFeedback}
          showInterruptInput={showInterruptInput}
          referenceAudio={referenceAudio}
          ttsInfo={ttsInfo}
          ttsSpeed={ttsSpeed}
          onGoToSegment={onGoToSegment}
          onUnderstood={onUnderstood}
          onNotUnderstood={onNotUnderstood}
          onStartClass={onStartClass}
          onStopClass={onStopClass}
          onInterruptClass={onInterruptClass}
          onResumeAfterInterrupt={onResumeAfterInterrupt}
          onDismissInterrupt={onDismissInterrupt}
          onPlayQuizFeedback={onPlayQuizFeedback}
          onAdvanceAfterQuiz={onAdvanceAfterQuiz}
          onQuizStillNotUnderstood={onQuizStillNotUnderstood}
          onOpenWrongBook={onOpenWrongBook}
          onReferenceAudioChange={onReferenceAudioChange}
          onChangeTtsSpeed={onChangeTtsSpeed}
          authRequired={authRequired}
          onLock={onLock}
          canFavorite={canFavorite}
          favoriteSaved={favoriteSaved}
          isEscalating={isEscalating}
          onSaveBoard={onSaveBoard}
          focusLabel={liveFocus}
          pptPage={activeLiveSegment?.ppt_page}
          onOpenCompanion={onOpenCompanion}
          companionUnread={companionUnread}
        />
      </div>
    </div>
  )
}

export default memo(Stage)
