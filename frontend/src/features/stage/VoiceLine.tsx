import LiveCaption from '../../components/LiveCaption'
import type { LiveState, RemedialMode } from '../../lib/liveReducer'
import type { QuickFeedbackState } from '../types'

export interface VoiceLineProps {
  liveState: LiveState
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

export default function VoiceLine({
  liveState,
  liveCaption,
  captionProgress,
  activeSentenceKeywords,
  liveFocus,
  placeholder,
  quickFeedback,
  onCloseQuickFeedback,
  onAdvanceAfterQuiz,
  onQuizStillNotUnderstood,
  onOpenWrongBook,
  showInterruptInput,
  interruptInput,
  onInterruptInputChange,
  onSubmitInterruptQuestion,
  onDismissInterrupt,
  onResumeAfterInterrupt,
  onInterruptClass,
  liveError,
  onReplaySegment,
  onDismissError,
}: VoiceLineProps) {
  return (
    <>
      <LiveCaption
        sentence={liveCaption}
        progressRatio={captionProgress}
        matchedKeywords={activeSentenceKeywords}
        isActive={
          liveState === 'playing' ||
          liveState === 'explaining' ||
          liveState === 'quiz-feedback' ||
          liveState === 'interrupting' ||
          liveState === 'resuming'
        }
        focusLabel={liveFocus}
        placeholder={placeholder}
      />

      {quickFeedback && (
        <div className="caption-fade relative mt-3 rounded-2xl border border-[#f3c969]/30 bg-[#f3c969]/[0.07] px-4 py-3 backdrop-blur-sm">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#fde68a]">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  quickFeedback.streaming
                    ? 'animate-pulse bg-[#f3c969]'
                    : 'bg-emerald-300'
                }`}
              />
              {quickFeedback.kind === 'wrong'
                ? (quickFeedback.retryCount ?? 0) > 0
                  ? `换个比喻再讲一遍（第 ${quickFeedback.retryCount} 次）`
                  : '错题一句话点拨'
                : quickFeedback.kind === 'explain'
                  ? '大白话速解'
                  : '老师即时点拨'}
              <span className="font-normal text-slate-400">
                {quickFeedback.streaming ? '· 正在组织语言' : '· 讲解完毕'}
              </span>
            </span>
            {!quickFeedback.streaming && !quickFeedback.readyToContinue && (
              <button
                type="button"
                onClick={onCloseQuickFeedback}
                className="rounded-full px-2 py-0.5 text-[11px] text-slate-400 transition hover:bg-white/10 hover:text-slate-200"
              >
                收起
              </button>
            )}
          </div>
          <p className="mt-1.5 text-[15px] leading-6 text-slate-100">
            {quickFeedback.text || '正在用大白话为你提炼要点…'}
            {quickFeedback.streaming && (
              <span className="caption-cursor ml-1 inline-block h-4 w-0.5 bg-[#f3c969] align-middle" />
            )}
          </p>
          {quickFeedback.kind === 'wrong' && quickFeedback.readyToContinue && (
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onAdvanceAfterQuiz(quickFeedback.segmentIndex)}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#f3c969] px-4 py-1.5 text-xs font-semibold text-slate-900 transition hover:bg-[#f7d47d]"
              >
                懂了，继续下一段
                <kbd className="rounded border border-slate-900/15 bg-slate-900/10 px-1.5 py-0.5 text-[10px] font-normal text-slate-800">
                  Enter
                </kbd>
              </button>
              <button
                type="button"
                onClick={onQuizStillNotUnderstood}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/[0.06] px-4 py-1.5 text-xs font-medium text-slate-100 transition hover:border-[#f3c969]/50 hover:bg-white/[0.12]"
              >
                还是不懂，再讲讲
                <kbd className="rounded border border-white/15 bg-white/5 px-1.5 py-0.5 text-[10px] font-normal text-slate-400">
                  R
                </kbd>
              </button>
              <button
                type="button"
                onClick={onOpenWrongBook}
                className="rounded-full border border-white/15 bg-white/[0.04] px-3 py-1.5 text-[11px] text-slate-300 transition hover:bg-white/[0.08] hover:text-white"
              >
                已记入错题本 · 查看
              </button>
            </div>
          )}
        </div>
      )}

      {showInterruptInput && (
        <div className="relative mt-4 rounded-2xl border border-amber-200/15 bg-amber-100/[0.04] p-4 backdrop-blur-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium text-amber-50/90">
              同学，怎么啦？
            </p>
            <span className="text-[11px] text-slate-400">
              说“等我一下”也可以
            </span>
          </div>

          <div className="mt-2.5 flex gap-2">
            <input
              autoFocus
              type="text"
              value={interruptInput}
              onChange={(event) => onInterruptInputChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  const question = interruptInput.trim()
                  if (question) {
                    onSubmitInterruptQuestion(question)
                  }
                }
              }}
              placeholder="例如：老师我去上厕所 / 等我一下 / 这里为什么这样推导？"
              className="min-w-0 flex-1 rounded-xl border border-white/10 bg-[#17181b] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-amber-200/30 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                const question = interruptInput.trim()
                if (question) {
                  onSubmitInterruptQuestion(question)
                }
              }}
              disabled={!interruptInput.trim()}
              className="shrink-0 rounded-xl bg-[#f3c969] px-4 py-2 text-sm font-semibold text-slate-900 transition hover:bg-[#f7d47d] disabled:cursor-not-allowed disabled:opacity-40"
            >
              发送
            </button>
          </div>

          <button
            type="button"
            onClick={onDismissInterrupt}
            className="mt-2 text-[11px] text-slate-400 underline decoration-dotted underline-offset-4 transition hover:text-slate-200"
          >
            先不问了
          </button>
        </div>
      )}

      {liveState === 'paused' && !showInterruptInput && (
        <div className="relative mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200/15 bg-amber-100/[0.04] p-4 backdrop-blur-sm">
          <div>
            <p className="text-sm font-medium text-amber-50/90">
              要继续刚才的内容吗？
            </p>
            <p className="mt-0.5 text-[11px] text-slate-400">
              老师的语音已经暂停，等你准备好了再继续
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onResumeAfterInterrupt}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#f3c969] px-4 py-1.5 text-sm font-semibold text-slate-900 transition hover:bg-[#f7d47d]"
            >
              继续刚才的内容
              <kbd className="rounded border border-slate-900/15 bg-slate-900/10 px-1.5 py-0.5 text-[10px] font-normal text-slate-800">
                Enter
              </kbd>
            </button>
            <button
              type="button"
              onClick={onInterruptClass}
              className="rounded-full border border-white/15 bg-white/5 px-3.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-white/10 hover:text-white"
            >
              我还有问题
            </button>
          </div>
        </div>
      )}

      {liveError && (
        <div className="relative mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/25 bg-amber-400/10 px-3.5 py-2 text-xs text-amber-100">
          <span className="min-w-0 flex-1">{liveError}</span>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onReplaySegment}
              className="rounded-full bg-[#f3c969] px-3 py-1 text-[11px] font-semibold text-slate-900 transition hover:bg-[#f7d47d]"
            >
              重试本段语音
            </button>
            <button
              type="button"
              onClick={onDismissError}
              className="text-[11px] text-amber-200/80 hover:text-white"
            >
              知道了
            </button>
          </div>
        </div>
      )}
    </>
  )
}
