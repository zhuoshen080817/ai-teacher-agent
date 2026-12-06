import { AnimatePresence, motion } from 'motion/react'
import { EXIT_TRANSITION, SPRINGS } from '../../styles/tokens'

export interface ToastProps {
  message: { text: string; tone: 'ok' | 'warn' } | null
}

export function Toast({ message }: ToastProps) {
  return (
    <AnimatePresence>
      {message && (
        <motion.div
          key={message.text}
          role="status"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 4, transition: EXIT_TRANSITION }}
          transition={SPRINGS.ui}
          className="pointer-events-none fixed bottom-20 left-1/2 z-toast flex -translate-x-1/2 items-center gap-2 rounded-md bg-surface-3 px-4 py-2 text-ui text-fg-1 shadow-e3"
        >
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              message.tone === 'warn' ? 'bg-accent' : 'bg-fg-2'
            }`}
          />
          <span>{message.text}</span>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
