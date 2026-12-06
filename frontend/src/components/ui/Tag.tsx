import type { ReactNode } from 'react'

export type TagTone = 'neutral' | 'accent' | 'success' | 'danger'

export interface TagProps {
  tone?: TagTone
  children: ReactNode
  className?: string
}

const TONE_CLASSES: Record<TagTone, string> = {
  neutral: 'bg-surface-3 text-fg-2',
  accent: 'bg-accent-soft text-accent',
  success: 'bg-success-soft text-success',
  danger: 'bg-danger-soft text-danger',
}

export function Tag({ tone = 'neutral', children, className = '' }: TagProps) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-xs px-2 py-0.5 text-meta ${TONE_CLASSES[tone]} ${className}`.trim()}
    >
      {children}
    </span>
  )
}
