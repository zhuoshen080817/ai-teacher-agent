import type { ReactNode } from 'react'

export interface KbdProps {
  children: ReactNode
  tone?: 'default' | 'on-accent'
  className?: string
}

export function Kbd({ children, tone = 'default', className = '' }: KbdProps) {
  const toneClass =
    tone === 'on-accent'
      ? 'bg-on-accent/12 text-on-accent'
      : 'bg-surface-3 text-fg-2 border border-line'

  return (
    <kbd
      className={`hidden lg:inline-flex items-center justify-center rounded-xs px-1.5 py-0.5 font-mono text-meta tabular-nums ${toneClass} ${className}`.trim()}
    >
      {children}
    </kbd>
  )
}
