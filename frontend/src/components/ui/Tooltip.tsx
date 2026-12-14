import type { ReactNode } from 'react'

export interface TooltipProps {
  label: string
  side?: 'top' | 'bottom'
  children: ReactNode
}

export function Tooltip({ label, side = 'bottom', children }: TooltipProps) {
  const posClass =
    side === 'top'
      ? 'bottom-full left-1/2 -translate-x-1/2 mb-2'
      : 'top-full left-1/2 -translate-x-1/2 mt-2'

  return (
    <span className="group/tooltip relative inline-flex items-center">
      {children}
      <span
        role="tooltip"
        className={`pointer-events-none hidden lg:block absolute z-toast whitespace-nowrap rounded-xs bg-surface-3 px-2 py-1 text-meta text-fg-1 opacity-0 shadow-e3 transition-opacity duration-150 group-hover/tooltip:opacity-100 group-hover/tooltip:delay-[400ms] group-focus-within/tooltip:opacity-100 ${posClass}`}
      >
        {label}
      </span>
    </span>
  )
}
