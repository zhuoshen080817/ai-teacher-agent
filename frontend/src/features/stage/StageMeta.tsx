import type { LiveState } from '../../lib/liveReducer'

export interface StageMetaProps {
  subject: string
  liveIndex: number
  totalSegments: number
  liveStepIndex: number
  totalSteps: number
  remedialActive: boolean
  companionFocus?: string
  focusLabel?: string
  pptPage?: number | null
  canFavorite: boolean
  isEscalating: boolean
  favoriteSaved: boolean
  liveStatusLabel: string
  liveStatusTone: string
  liveState: LiveState
  isLiveBusy: boolean
  onSaveBoard: () => void
  onGoToSegment: (index: number) => void
}

export default function StageMeta({
  subject,
  liveIndex,
  totalSegments,
  liveStepIndex,
  totalSteps,
  remedialActive,
  canFavorite,
  isEscalating,
  favoriteSaved,
  liveStatusLabel,
  liveStatusTone,
  liveState,
  isLiveBusy,
  onSaveBoard,
  onGoToSegment,
}: StageMetaProps) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-2.5 lg:px-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-red-400/10 px-2.5 py-1 text-[11px] font-semibold tracking-wide text-red-300">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-400/80" />
            LIVE
          </span>
          <span className="text-sm font-medium text-slate-100">
            动态板书画布
          </span>
          <span className="hidden text-xs text-slate-500 sm:inline">
            · {subject.trim() || '通用课程'}
          </span>
        </div>

        <div className="flex items-center gap-2 text-xs text-slate-400">
          <button
            type="button"
            onClick={onSaveBoard}
            disabled={!canFavorite || isEscalating}
            title={
              canFavorite
                ? '保存当前板书快照，可在「我的收藏」中回放'
                : '当前没有可收藏的 HTML 板书'
            }
            className="inline-flex items-center gap-1.5 rounded-full border border-[#f3c969]/25 bg-[#f3c969]/[0.08] px-2.5 py-1 text-[11px] font-medium text-[#f3c969] transition hover:bg-[#f3c969]/[0.14] disabled:cursor-not-allowed disabled:border-white/10 disabled:bg-white/[0.04] disabled:text-slate-500"
          >
            <svg
              className="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M17.25 3.75H6.75A1.5 1.5 0 0 0 5.25 5.25v15l6.75-4.5 6.75 4.5v-15a1.5 1.5 0 0 0-1.5-1.5Z"
              />
            </svg>
            {favoriteSaved ? '已收藏' : '收藏当前板书'}
          </button>

          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] ${liveStatusTone}`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                liveState === 'playing' || liveState === 'listening'
                  ? 'animate-pulse bg-current'
                  : 'bg-current opacity-60'
              }`}
            />
            {liveStatusLabel}
          </span>

          <button
            type="button"
            onClick={() => onGoToSegment(liveIndex - 1)}
            disabled={isLiveBusy || liveIndex === 0}
            aria-label="上一个分镜"
            className="flex h-7 w-7 items-center justify-center rounded-full border border-white/10 bg-white/5 text-sm text-slate-300 transition hover:border-white/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-30"
          >
            ‹
          </button>
          <button
            type="button"
            onClick={() => onGoToSegment(liveIndex + 1)}
            disabled={isLiveBusy || liveIndex >= totalSegments - 1}
            aria-label="下一个分镜"
            className="flex h-7 w-7 items-center justify-center rounded-full border border-white/10 bg-white/5 text-sm text-slate-300 transition hover:border-white/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-30"
          >
            ›
          </button>
        </div>
      </div>

      <div className="relative px-4 pt-3.5 lg:px-5">
        <span className="lecture-canvas__number" aria-hidden="true">
          {String(liveIndex + 1).padStart(2, '0')}
        </span>

        <div className="relative flex items-end justify-between gap-3">
          <div className="text-[11px] uppercase tracking-[0.2em] text-slate-400">
            {remedialActive
              ? 'Remedial · 补救板书'
              : `Segment ${String(liveIndex + 1).padStart(2, '0')}`}
            {liveStepIndex >= 0 && totalSteps > 0 && (
              <span className="ml-2 normal-case tracking-normal text-slate-400">
                步骤 {liveStepIndex + 1}/{totalSteps}
              </span>
            )}
          </div>
          <span className="text-[11px] text-slate-400">
            {remedialActive
              ? '伴读举手后新增'
              : `分镜 ${liveIndex + 1} / ${totalSegments || 1}`}
          </span>
        </div>
      </div>
    </>
  )
}
