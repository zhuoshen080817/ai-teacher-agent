import { forwardRef, useState, type ReactNode } from 'react'
import { motion, type HTMLMotionProps } from 'motion/react'
import { SPRINGS } from '../../styles/tokens'
import { Kbd } from './Kbd'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger-ghost'
export type ButtonSize = 'sm' | 'md' | 'lg'

export interface ButtonProps extends Omit<HTMLMotionProps<'button'>, 'children'> {
  variant?: ButtonVariant
  size?: ButtonSize
  kbd?: string
  children: ReactNode
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-accent text-on-accent hover:bg-accent-hover active:bg-accent-press font-semibold',
  secondary:
    'bg-surface-3 text-fg-1 border border-line shadow-e1 hover:border-line-strong hover:bg-surface-3 active:bg-surface-2 active:border-line-strong',
  ghost:
    'bg-transparent text-fg-2 hover:bg-surface-3 hover:text-fg-1 active:bg-surface-3 active:text-fg-1',
  'danger-ghost':
    'bg-transparent text-danger hover:bg-danger-soft active:bg-danger-soft',
}

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'min-h-[44px] min-w-[44px] lg:min-h-0 lg:min-w-0 lg:h-7 px-3 lg:px-2.5 text-meta gap-1.5',
  md: 'min-h-[44px] min-w-[44px] lg:min-h-0 lg:min-w-0 lg:h-9 px-4 text-ui gap-2',
  lg: 'min-h-[44px] min-w-[44px] h-11 px-5 text-body gap-2',
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = 'secondary',
      size = 'md',
      kbd,
      children,
      className = '',
      disabled,
      type = 'button',
      onPointerDown,
      onPointerUp,
      onPointerCancel,
      onPointerLeave,
      ...rest
    },
    ref,
  ) => {
    const [pressed, setPressed] = useState(false)

    return (
      <motion.button
        ref={ref}
        type={type}
        disabled={disabled}
        animate={{ scale: pressed && !disabled ? 0.97 : 1 }}
        transition={
          pressed ? { duration: 0.06, ease: 'linear' } : SPRINGS.press
        }
        onPointerDown={(e) => {
          if (!disabled) setPressed(true)
          onPointerDown?.(e)
        }}
        onPointerUp={(e) => {
          setPressed(false)
          onPointerUp?.(e)
        }}
        onPointerCancel={(e) => {
          setPressed(false)
          onPointerCancel?.(e)
        }}
        onPointerLeave={(e) => {
          setPressed(false)
          onPointerLeave?.(e)
        }}
        className={`inline-flex shrink-0 cursor-pointer items-center justify-center rounded-sm font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-accent/60 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-45 ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`.trim()}
        {...rest}
      >
        {children}
        {kbd && (
          <Kbd tone={variant === 'primary' ? 'on-accent' : 'default'}>
            {kbd}
          </Kbd>
        )}
      </motion.button>
    )
  },
)

Button.displayName = 'Button'
