import ChalkBoard from '../../components/ChalkBoard'
import DynamicBoard, { type BoardTrigger } from '../../components/DynamicBoard'
import LectureBoard from '../../components/LectureBoard'
import type { LiveState, RemedialMode, RemedialSegment } from '../../lib/liveReducer'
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

export interface StageProps {
  subject: string
  liveState: LiveState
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
  liveStatusLabel: string
  liveStatusTone: string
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
}

export default function Stage({
  subject,
  liveState,
  liveIndex,
  liveStepIndex,
  totalSteps,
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
  liveStatusLabel,
  liveStatusTone,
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
}: StageProps) {
  const boardIsActive =
    liveState === 'playing' ||
    liveState === 'explaining' ||
    liveState === 'interrupting' ||
    liveState === 'resuming'

  return (
    <div className="lecture-canvas relative overflow-hidden rounded-[24px] border border-white/12">
      <StageMeta
        subject={subject}
        liveIndex={liveIndex}
        totalSegments={liveStoryboard.length}
        liveStepIndex={liveStepIndex}
        totalSteps={totalSteps}
        remedialActive={remedialActive}
        canFavorite={canFavorite}
        isEscalating={isEscalating}
        favoriteSaved={favoriteSaved}
        liveStatusLabel={liveStatusLabel}
        liveStatusTone={liveStatusTone}
        liveState={liveState}
        isLiveBusy={isLiveBusy}
        onSaveBoard={onSaveBoard}
        onGoToSegment={onGoToSegment}
      />

      {companionRaised && (
        <div className="mx-4 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#f3c969]/25 bg-[#f3c969]/[0.06] px-4 py-3 lg:mx-6">
          <div className="flex items-center gap-3">
            <span className="relative flex h-2.5 w-2.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#f3c969]/60" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[#f3c969]" />
            </span>
            <div>
              <p className="text-xs font-semibold tracking-wide text-[#f3c969]">
                {remedialMode === 'quiz' ? '错题拆解中' : '伴读向老师举手了'}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-400">
                {remedialMode === 'quiz'
                  ? remedialActive
                    ? `李老师正在拆解：${companionFocus || '这道错题'}`
                    : '李老师正在把这道题拆成更小的步骤…'
                  : remedialActive
                    ? `李老师正在单独讲解：${companionFocus || '你的薄弱点'}`
                    : '李老师已暂停原进度，正在重新备课…'}
              </p>
            </div>
          </div>
          <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10px] uppercase tracking-[0.16em] text-slate-400">
            {remedialMode === 'quiz'
              ? 'Quiz → Teacher'
              : 'Companion → Teacher'}
          </span>
        </div>
      )}

      <div className="relative px-4 pb-4 lg:px-5">
        <div className="relative mt-2.5">
          {remedialActive && remedialBoard ? (
            remedialBoard.beats && remedialBoard.beats.length > 0 ? (
              <ChalkBoard
                key={`remedial-chalk-${remedialKey}`}
                beats={remedialBoard.beats}
                triggeredIds={triggeredBeatIds}
                triggeredKeywordMap={triggeredKeywordMap}
                activeBeatId={activeBeatId}
                segmentIndex={liveIndex}
                focusLabel={
                  companionFocus ? `补救：${companionFocus}` : '补救板书'
                }
                label="极速补救板书"
                isActive={boardIsActive}
              />
            ) : (
              <DynamicBoard
                key={`remedial-${remedialKey}`}
                htmlCode={remedialBoard.html_code}
                trigger={boardTrigger}
                segmentIndex={liveIndex}
                focusLabel={
                  companionFocus ? `补救：${companionFocus}` : '补救板书'
                }
                label="补救板书"
                fallbackText={remedialBoard.speech_intro}
                onAnimationComplete={onBoardAnimationComplete}
                isActive={boardIsActive}
              />
            )
          ) : activeLiveSegment?.beats && activeLiveSegment.beats.length > 0 ? (
            <ChalkBoard
              key={`chalk-${liveIndex}`}
              beats={activeLiveSegment.beats}
              triggeredIds={triggeredBeatIds}
              triggeredKeywordMap={triggeredKeywordMap}
              activeBeatId={activeBeatId}
              segmentIndex={liveIndex}
              pptPage={activeLiveSegment.ppt_page}
              focusLabel={liveFocus}
              isActive={boardIsActive}
            />
          ) : activeLiveSegment?.html_code ? (
            <DynamicBoard
              key={`dynamic-${liveIndex}`}
              htmlCode={activeLiveSegment.html_code}
              trigger={boardTrigger}
              segmentIndex={liveIndex}
              focusLabel={liveFocus}
              pptPage={activeLiveSegment.ppt_page}
              highlightLines={activeLiveSegment.highlight_lines}
              fallbackText={activeLiveSegment.speech_intro}
              onAnimationComplete={onBoardAnimationComplete}
              isActive={boardIsActive}
            />
          ) : (
            <LectureBoard
              content={activeLiveSegment?.board_content ?? ''}
              segmentIndex={liveIndex}
              highlightLines={liveHighlightLines}
              focusLabel={liveFocus}
              isActive={boardIsActive}
            />
          )}

          {isPreparing && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-5 rounded-2xl bg-[#0f1114]/90 backdrop-blur-sm">
              <span className="prep-breath" aria-hidden="true" />
              <div className="text-center">
                <p className="text-sm font-medium text-slate-100">
                  {prepareLine || '李老师正在准备讲稿与语音...'}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  首次合成需要几秒，请稍候
                </p>
              </div>
            </div>
          )}
        </div>

        <VoiceLine
          liveState={liveState}
          liveCaption={liveCaption}
          captionProgress={captionProgress}
          activeSentenceKeywords={activeSentenceKeywords}
          liveFocus={liveFocus}
          placeholder={
            activeStep?.speech_text
              ? splitFirstSentence(activeStep.speech_text)
              : '点击「开始上课」，老师会边讲边凭关键词书写黑板'
          }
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

        <QuizSheet
          liveState={liveState}
          activeQuiz={activeQuiz}
          quizChoice={quizChoice}
          quizVerdict={quizVerdict}
          renderInlineText={renderQuizInlineText}
          onSelect={onQuizSelect}
          onPlayFeedback={onPlayQuizFeedback}
        />

        <ActionDock
          liveState={liveState}
          liveIndex={liveIndex}
          liveStoryboard={liveStoryboard}
          isLiveBusy={isLiveBusy}
          isLiveActive={isLiveActive}
          remedialActive={remedialActive}
          remedialMode={remedialMode}
          referenceAudio={referenceAudio}
          ttsInfo={ttsInfo}
          ttsSpeed={ttsSpeed}
          onGoToSegment={onGoToSegment}
          onUnderstood={onUnderstood}
          onNotUnderstood={onNotUnderstood}
          onStartClass={onStartClass}
          onStopClass={onStopClass}
          onInterruptClass={onInterruptClass}
          onReferenceAudioChange={onReferenceAudioChange}
          onChangeTtsSpeed={onChangeTtsSpeed}
        />
      </div>
    </div>
  )
}
