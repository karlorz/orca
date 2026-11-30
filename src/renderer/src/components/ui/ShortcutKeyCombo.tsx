import React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

const comboVariants = cva('inline-flex items-center gap-1', {
  variants: {
    variant: {
      default: '',
      inline: 'gap-0',
      button: 'gap-0.5 opacity-60',
      tooltip: 'gap-0.5'
    }
  },
  defaultVariants: { variant: 'default' }
})

const capVariants = cva(
  'inline-flex min-w-6 items-center justify-center rounded border border-border/80 bg-secondary/70 px-1.5 py-0.5 text-xs font-medium text-muted-foreground shadow-sm',
  {
    variants: {
      variant: {
        default: '',
        inline: 'min-w-0 border-0 bg-transparent p-0 text-2xs text-current shadow-none',
        button: 'min-w-0 border-0 bg-transparent p-0 text-2xs text-current shadow-none',
        tooltip:
          'min-w-0 border-background/30 bg-background/10 px-1 py-0 text-3xs text-background shadow-none'
      }
    },
    defaultVariants: { variant: 'default' }
  }
)

const separatorVariants = cva('mx-0.5 text-xs text-muted-foreground', {
  variants: {
    variant: {
      default: '',
      inline: 'text-2xs text-current',
      button: 'text-2xs text-current',
      tooltip: 'mx-0 text-3xs text-background/70'
    }
  },
  defaultVariants: { variant: 'default' }
})

function KeyCap({
  label,
  className,
  variant
}: VariantProps<typeof capVariants> & {
  label: React.ReactNode
  className?: string
}): React.JSX.Element {
  return <span className={cn(capVariants({ variant }), className)}>{label}</span>
}

type ShortcutKeyComboProps = VariantProps<typeof comboVariants> & {
  keys: string[]
  className?: string
  separatorClassName?: string
  // Override cap colors when chips sit on a non-default surface (e.g. a filled primary card).
  keyCapClassName?: string
  /** `compact`: a small flat cap that sits inside a line of text or a button label. */
  size?: 'default' | 'compact'
  renderKey?: (key: string) => React.ReactNode
  // Double taps use repeated labels/glyphs with a space instead of +.
  doubleTap?: boolean
}

export function ShortcutKeyCombo({
  keys,
  className,
  separatorClassName,
  keyCapClassName,
  size = 'default',
  variant = 'default',
  renderKey,
  doubleTap = false
}: ShortcutKeyComboProps): React.JSX.Element {
  const t = useTranslate()
  const isMac = navigator.userAgent.includes('Mac')

  return (
    <span
      data-slot="shortcut-key-combo"
      className={cn(comboVariants({ variant }), className)}
      title={
        doubleTap && keys.length > 0
          ? t('auto.components.ShortcutKeyCombo.07eb4985a1', 'Double-tap {{value0}}', {
              value0: keys[0]
            })
          : undefined
      }
    >
      {keys.map((key, index) => (
        <React.Fragment key={`${key}-${index}`}>
          <KeyCap
            variant={variant}
            label={renderKey ? renderKey(key) : key}
            className={cn(
              size === 'compact' && 'min-w-0 px-1 py-0 text-2xs shadow-none',
              keyCapClassName
            )}
          />
          {/* Mac uses adjacent glyphs; Windows/Linux use +. Double taps use a space. */}
          {!isMac && !doubleTap && index < keys.length - 1 ? (
            <span className={cn(separatorVariants({ variant }), separatorClassName)}>+</span>
          ) : null}
        </React.Fragment>
      ))}
    </span>
  )
}
