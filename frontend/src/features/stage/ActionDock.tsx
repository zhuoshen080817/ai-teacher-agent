import type { LiveState, RemedialMode } from '../../lib/liveReducer'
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
  isLiveBusy,
  isLiveActive,
  remedialActive,
  remedialMode,
  referenceAudio,
  ttsInfo,
  ttsSpeed,
  onGoToSegment,
  onUnderstood,
  onNotUnderstood,
  onStartClass,
  onStopClass,
  onInterruptClass,
  onReferenceAudioChange,
  onChangeTtsSpeed,
}: ActionDockProps) {
  return (
    <>
      {isLiveActive && (
        <button
          type="button"
          onClick={onInterruptClass}
          className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 rounded-full bg-[#f3c969] px-4 py-2.5 text-sm font-semibold text-slate-900 shadow-[0_12px_30px_-10px_rgba(243,201,105,0.45)] transition hover:bg-[#f7d47d] sm:bottom-6 sm:right-6"
          title="随时暂停课程并提问（空格键）"
        >
          <svg
            className="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M12 18.75a6 6 0 0 0 6-6v-1.5m-6 7.5a6 6 0 0 1-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 0 1-3-3V4.5a3 3 0 0 1 6 0v8.25a3 3 0 0 1-3 3Z"
            />
          </svg>
          举手打断
          <kbd className="rounded border border-slate-900/15 bg-slate-900/10 px-1.5 py-0.5 text-[10px] font-medium text-slate-800">
            Space
          </kbd>
        </button>
      )}

      <div className="relative mt-3 rounded-2xl border border-white/10 bg-white/[0.035] px-3.5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {liveStoryboard.length > 0 && (
              <div className="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1">
                {liveStoryboard.map((segment, index) => (
                  <button
                    key={`live-dot-${segment.segment_id}-${index}`}
                    type="button"
                    onClick={() => onGoToSegment(index)}
                    disabled={isLiveBusy}
                    aria-label={`切换到第 ${index + 1} 段分镜`}
                    title={`第 ${index + 1} 段`}
                    className={`h-2 rounded-full transition-all ${
                      index === liveIndex
                        ? 'w-5 bg-[#f3c969]'
                        : 'w-2 bg-white/25 hover:bg-white/50'
                    } disabled:cursor-not-allowed`}
                  />
                ))}
                <span className="ml-1 text-[11px] tabular-nums text-slate-300">
                  {liveIndex + 1}/{liveStoryboard.length}
                </span>
              </div>
            )}
            <span className="text-xs text-slate-400">
              {liveState === 'waiting'
                ? '讲完这一段啦，听懂了吗？'
                : liveState === 'playing'
                  ? '正在讲解，随时按空格举手打断'
                  : liveState === 'ended'
                    ? '本节课内容已全部讲完'
                    : '点击开始上课，边讲边写黑板'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {liveState === 'waiting' && (
              <>
                <button
                  type="button"
                  onClick={onUnderstood}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#f3c969] px-4 py-1.5 text-sm font-semibold text-slate-900 shadow-xs transition hover:bg-[#f7d47d]"
                >
                  {remedialActive
                    ? remedialMode === 'quiz'
                      ? '听懂了，继续下一段'
                      : '听懂了，回到课堂'
                    : '听懂了，下一步'}
                  <kbd className="rounded border border-slate-900/15 bg-slate-900/10 px-1.5 py-0.5 text-[10px] font-normal text-slate-800">
                    Enter
                  </kbd>
                </button>
                <button
                  type="button"
                  onClick={onNotUnderstood}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.05] px-3.5 py-1.5 text-sm font-medium text-slate-200 transition hover:border-white/30 hover:bg-white/[0.1]"
                >
                  没听懂，再讲讲
                  <kbd className="rounded border border-white/15 bg-white/5 px-1.5 py-0.5 text-[10px] font-normal text-slate-400">
                    R
                  </kbd>
                </button>
              </>
            )}

            {isLiveActive ? (
              <button
                type="button"
                onClick={onStopClass}
                className="rounded-full border border-rose-400/25 bg-rose-500/[0.08] px-3.5 py-1.5 text-xs font-medium text-rose-200 transition hover:border-rose-400/50 hover:bg-rose-500/15"
              >
                结束上课
              </button>
            ) : (
              <button
                type="button"
                onClick={onStartClass}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#f3c969] px-5 py-1.5 text-sm font-semibold text-slate-900 transition hover:bg-[#f7d47d]"
              >
                {liveState === 'ended' ? '重新上课' : '开始上课'}
                <kbd className="rounded border border-slate-900/15 bg-slate-900/10 px-1.5 py-0.5 text-[10px] font-normal text-slate-800">
                  Enter
                </kbd>
              </button>
            )}
          </div>
        </div>

        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-white/8 pt-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/12 bg-white/[0.04] px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-white/25 hover:text-white">
              <input
                type="file"
                accept=".mp3,.wav,.m4a,audio/*"
                className="hidden"
                onChange={(event) => {
                  onReferenceAudioChange(event.target.files?.[0] ?? null)
                  event.target.value = ''
                }}
              />
              <svg
                className="h-3 w-3"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M12 18.75a6 6 0 0 0 6-6v-1.5m-6 7.5a6 6 0 0 1-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 0 1-3-3V4.5a3 3 0 0 1 6 0v8.25a3 3 0 0 1-3 3Z"
                />
              </svg>
              {referenceAudio?.name ?? '参考音频'}
            </label>

            {referenceAudio && (
              <button
                type="button"
                onClick={() => onReferenceAudioChange(null)}
                className="text-[11px] text-slate-400 transition hover:text-rose-300"
              >
                移除
              </button>
            )}

            <span
              className="text-[11px] text-slate-400"
              title={
                ttsInfo?.model && ttsInfo?.voice
                  ? `${ttsInfo.model} / ${ttsInfo.voice}`
                  : undefined
              }
            >
              音色：{ttsInfo?.display_name ?? '龙安欢'}
              {ttsInfo?.model ? ` · ${ttsInfo.model}` : ' · CosyVoice'}
              {' · 克隆即将开放'}
            </span>
          </div>

          <div
            className="flex items-center gap-1 rounded-full border border-white/12 bg-white/[0.04] p-0.5"
            title="语速由后端 CosyVoice 原生合成，从下一句开始生效，音质不失真"
          >
            <span className="px-2 text-[10px] text-slate-400">语速</span>
            {[0.8, 1, 1.2].map((speedOption) => (
              <button
                key={`speed-${speedOption}`}
                type="button"
                onClick={() => onChangeTtsSpeed(speedOption)}
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition ${
                  Math.abs(ttsSpeed - speedOption) < 0.05
                    ? 'bg-[#f3c969] text-slate-900'
                    : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                {speedOption.toFixed(1)}x
              </button>
            ))}
          </div>
        </div>
      </div>
    </>
  )
}
