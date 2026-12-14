import { useEffect, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { EXIT_TRANSITION, SPRINGS } from '../../styles/tokens'

export interface SheetProps {
  open: boolean
  onClose: () => void
  side?: 'right' | 'bottom'
  ariaLabel?: string
  children: ReactNode
  className?: string
}

export function Sheet({
  open,
  onClose,
  side = 'right',
  ariaLabel = '侧边抽屉',
  children,
  className = '',
}: SheetProps) {
  useEffect(() => {
    if (!open) return
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [open, onClose])

  const isRight = side === 'right'

  return (
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-drawer flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-label={ariaLabel}
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={EXIT_TRANSITION}
            onClick={onClose}
            className="modal-scrim fixed inset-0"
            aria-hidden="true"
          />

          <motion.div
            initial={isRight ? { x: '100%' } : { y: '100%' }}
            animate={isRight ? { x: 0 } : { y: 0 }}
            exit={isRight ? { x: '100%' } : { y: '100%' }}
            transition={SPRINGS.sheet}
            className={
              isRight
                ? `relative z-drawer flex h-full w-[480px] max-w-[92vw] flex-col rounded-l-lg bg-surface-1 pb-[env(safe-area-inset-bottom)] shadow-e3 ${className}`.trim()
                : `relative z-drawer mt-auto flex max-h-[82dvh] w-full flex-col rounded-t-lg bg-surface-1 pb-[env(safe-area-inset-bottom)] shadow-e3 ${className}`.trim()
            }
          >
            {children}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  )
}
