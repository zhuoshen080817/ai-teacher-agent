import { forwardRef, type ButtonHTMLAttributes } from 'react'
import { Icon, type IconName } from './Icon'
import { Tooltip } from './Tooltip'

export interface IconButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: IconName
  label: string
  size?: 'sm' | 'md'
  active?: boolean
  badgeDot?: boolean
  tooltip?: string
  tooltipSide?: 'top' | 'bottom'
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(
  (
    {
      icon,
      label,
      size = 'md',
      active = false,
      badgeDot = false,
      tooltip,
      tooltipSide = 'bottom',
      className = '',
      type = 'button',
      ...rest
    },
    ref,
  ) => {
    const sizeClass =
      size === 'sm' ? 'size-touch lg:h-7 lg:w-7' : 'size-touch lg:h-8 lg:w-8'
    const positionClass = /\b(?:absolute|fixed|sticky)\b/.test(className)
      ? ''
      : 'relative'
    const displayClass = /\bhidden\b/.test(className) ? '' : 'inline-flex'
    const toneClass = active
      ? 'text-accent bg-accent-soft active:scale-95'
      : 'text-fg-2 hover:bg-surface-3 hover:text-fg-1 active:bg-surface-3 active:text-fg-1 active:scale-95'

    const btn = (
      <button
        ref={ref}
        type={type}
        aria-label={label}
        className={`${positionClass} ${displayClass} shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-accent/60 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-40 ${sizeClass} ${toneClass} ${className}`.trim()}
        {...rest}
      >
        <Icon name={icon} />
        {badgeDot && (
          <span
            aria-hidden="true"
            className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-danger"
          />
        )}
      </button>
    )

    if (tooltip) {
      return (
        <Tooltip label={tooltip} side={tooltipSide}>
          {btn}
        </Tooltip>
      )
    }

    return btn
  },
)

IconButton.displayName = 'IconButton'
