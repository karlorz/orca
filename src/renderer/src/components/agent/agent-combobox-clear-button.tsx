import React from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

export function AgentComboboxClearButton({
  disabled,
  onClear,
  onClosed,
  triggerRef
}: {
  disabled?: boolean
  onClear: () => void
  onClosed: () => void
  triggerRef: React.RefObject<HTMLButtonElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          disabled={disabled}
          type="button"
          variant="ghost"
          size="icon-xs"
          className="absolute right-8 top-1/2 -translate-y-1/2"
          aria-label={t('components.agentCombobox.clearSelection', 'Clear agent selection')}
          onClick={() => {
            onClear()
            onClosed()
            triggerRef.current?.focus()
          }}
        >
          <X />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {t('components.agentCombobox.clearSelection', 'Clear agent selection')}
      </TooltipContent>
    </Tooltip>
  )
}
