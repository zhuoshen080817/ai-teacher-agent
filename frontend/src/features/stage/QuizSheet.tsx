import type { LiveState } from '../../lib/liveReducer'
import type { QuizInlineRenderer, StoryboardQuiz } from '../types'

export interface QuizSheetProps {
  liveState: LiveState
  activeQuiz: StoryboardQuiz | null
  quizChoice: string | null
  quizVerdict: 'correct' | 'wrong' | null
  renderInlineText: QuizInlineRenderer
  onSelect: (letter: string) => void
  onPlayFeedback: (kind: 'correct' | 'guess', chosenAnswer: string) => void
}

export default function QuizSheet({
  liveState,
  activeQuiz,
  quizChoice,
  quizVerdict,
  renderInlineText,
  onSelect,
  onPlayFeedback,
}: QuizSheetProps) {
  if ((liveState !== 'quiz' && liveState !== 'quiz-feedback') || !activeQuiz) {
    return null
  }

  return (
    <div className="relative mt-4 rounded-2xl border border-white/10 bg-white/[0.03] p-4 backdrop-blur-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.06] px-2.5 py-1 text-[11px] font-semibold text-slate-200">
          <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
          随堂小测
        </span>
        <span className="text-[11px] text-slate-400">
          {liveState === 'quiz-feedback'
            ? ''
            : quizVerdict === 'correct'
              ? '答对了，是真懂还是蒙的？'
              : '点击选项或按 A-D 作答'}
        </span>
      </div>

      <p className="mt-2.5 text-sm leading-7 text-slate-100">
        {renderInlineText(activeQuiz.question)}
      </p>

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {activeQuiz.options.map((option, index) => {
          const letter = String.fromCharCode(65 + index)
          const isChosen = quizChoice === letter
          const isAnswer = letter === activeQuiz.correct_answer
          const revealed = quizVerdict !== null

          let tone =
            'border-white/10 bg-white/[0.03] text-slate-200 hover:border-white/25 hover:bg-white/[0.07]'
          if (revealed && isAnswer) {
            tone =
              'border-emerald-300/50 bg-emerald-400/[0.14] text-emerald-50 ring-1 ring-emerald-300/30'
          } else if (revealed && isChosen && !isAnswer) {
            tone = 'border-red-300/45 bg-red-400/[0.14] text-red-50'
          } else if (isChosen) {
            tone = 'border-white/40 bg-white/[0.1] text-white'
          }

          return (
            <button
              key={`${letter}-${index}`}
              type="button"
              onClick={() => onSelect(letter)}
              disabled={quizChoice !== null}
              className={`flex items-start justify-between gap-2.5 rounded-xl border px-3 py-2 text-left text-sm leading-6 transition disabled:cursor-not-allowed ${tone}`}
            >
              <span className="flex min-w-0 items-start gap-2.5">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-current/35 text-[11px] font-semibold">
                  {letter}
                </span>
                <span className="min-w-0 break-words text-[13.5px] leading-6">
                  {renderInlineText(option)}
                </span>
              </span>
              {revealed && isAnswer && (
                <span className="mt-0.5 shrink-0 rounded-full bg-emerald-400/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-200">
                  ✓ 正确答案
                </span>
              )}
              {revealed && isChosen && !isAnswer && (
                <span className="mt-0.5 shrink-0 rounded-full bg-red-400/20 px-2 py-0.5 text-[10px] font-semibold text-red-200">
                  ✕ 你的选择
                </span>
              )}
            </button>
          )
        })}
      </div>

      {quizVerdict === 'correct' && liveState === 'quiz' && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              onPlayFeedback('correct', quizChoice ?? activeQuiz.correct_answer)
            }
            className="inline-flex items-center gap-1.5 rounded-full bg-[#f3c969] px-4 py-1.5 text-xs font-semibold text-slate-900 transition hover:bg-[#f7d47d]"
          >
            我真懂了
            <kbd className="rounded border border-slate-900/15 bg-slate-900/10 px-1.5 py-0.5 text-[10px] font-normal text-slate-800">
              Enter
            </kbd>
          </button>
          <button
            type="button"
            onClick={() =>
              onPlayFeedback('guess', quizChoice ?? activeQuiz.correct_answer)
            }
            className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-4 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-white/10 hover:text-white"
          >
            我是蒙的
            <kbd className="rounded border border-white/15 bg-white/5 px-1.5 py-0.5 text-[10px] font-normal text-slate-400">
              G
            </kbd>
          </button>
          <span className="text-[11px] text-slate-400">
            答对也要听李老师讲清原理
          </span>
        </div>
      )}
    </div>
  )
}
