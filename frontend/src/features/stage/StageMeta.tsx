import { memo } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { IconButton } from '../../components/ui'
import { prefetchFavoriteConfirm } from '../../lib/lazyModules'
import type { LiveState } from '../../lib/liveReducer'
import { EXIT_TRANSITION, SPRINGS } from '../../styles/tokens'

export interface StageMetaProps {
  subject?: string
  liveIndex: number
  totalSegments: number
  liveStepIndex?: number
  totalSteps?: number
  remedialActive: boolean
  companionFocus?: string
  focusLabel?: string
  pptPage?: number | null
  canFavorite: boolean
  isEscalating: boolean
  favoriteSaved: boolean
  liveStatusLabel?: string
  liveStatusTone?: string
  liveState?: LiveState
  isLiveBusy?: boolean
  onSaveBoard: () => void
  onGoToSegment?: (index: number) => void
}

function StageMeta({
  liveIndex,
  totalSegments,
  remedialActive,
  companionFocus,
  focusLabel,
  pptPage,
  canFavorite,
  isEscalating,
  favoriteSaved,
  onSaveBoard,
}: StageMetaProps) {
  const segTotal = Math.max(totalSegments, 1)
  const segIndexText = `${String(liveIndex + 1).padStart(2, '0')} / ${String(
    segTotal,
  ).padStart(2, '0')}`

  const displayFocus = remedialActive
    ? `补救 · ${companionFocus?.trim() || focusLabel?.trim() || '当前难点'}`
    : focusLabel?.trim() || ''

  return (
    <div className="flex min-h-11 shrink-0 items-center justify-between gap-2 border-b border-line-subtle px-3 lg:h-10 lg:gap-4 lg:px-6">
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="shrink-0 rounded-xs border border-line-subtle bg-surface-2 px-2 py-0.5 text-meta tabular-nums text-fg-2">
          {segIndexText}
        </span>

        {displayFocus && (
          <>
            <span className="text-meta text-fg-3" aria-hidden="true">
              ·
            </span>
            <AnimatePresence mode="wait">
              <motion.span
                key={remedialActive ? `remedial-${displayFocus}` : displayFocus}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, transition: EXIT_TRANSITION }}
                transition={SPRINGS.snappy}
                className="truncate text-ui text-fg-2"
              >
                {displayFocus}
              </motion.span>
            </AnimatePresence>
          </>
        )}

        {typeof pptPage === 'number' && pptPage > 0 && (
          <>
            <span className="text-meta text-fg-3" aria-hidden="true">
              ·
            </span>
            <span className="shrink-0 text-meta tabular-nums text-fg-3">
              PPT p.{pptPage}
            </span>
          </>
        )}
      </div>

      <motion.div
        key={favoriteSaved ? 'saved' : 'unsaved'}
        initial={favoriteSaved ? { scale: 0.6 } : false}
        animate={{ scale: 1 }}
        transition={SPRINGS.pop}
        className="shrink-0"
      >
        <IconButton
          size="sm"
          icon={favoriteSaved ? 'bookmark-filled' : 'bookmark'}
          label={favoriteSaved ? '已收藏当前板书' : '收藏当前板书'}
          tooltip={favoriteSaved ? '已收藏' : '收藏板书'}
          active={favoriteSaved}
          disabled={!canFavorite || isEscalating}
          onMouseEnter={prefetchFavoriteConfirm}
          onFocus={prefetchFavoriteConfirm}
          onClick={onSaveBoard}
        />
      </motion.div>
    </div>
  )
}

export default memo(StageMeta)
