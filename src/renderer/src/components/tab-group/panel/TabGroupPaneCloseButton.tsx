import type { RefObject } from 'react'
import { X } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

export function TabGroupPaneCloseButton({
  buttonRef,
  onCloseGroup
}: {
  buttonRef: RefObject<HTMLButtonElement | null>
  onCloseGroup: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const closeLabel = t(
    'auto.components.tab.group.TabGroupPanel.closePaneColumn',
    'Close split pane'
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          ref={buttonRef}
          type="button"
          data-pane-close-trigger=""
          aria-label={closeLabel}
          onClick={(event) => {
            event.stopPropagation()
            onCloseGroup()
          }}
          className="my-auto flex h-7 w-7 shrink-0 items-center justify-center gap-1 rounded-md text-muted-foreground hover:bg-accent/50 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent @min-[481px]/tab-strip:w-auto @min-[481px]/tab-strip:px-1.5 @max-[163px]/tab-strip:hidden group-has-[[data-pinned-home-with-strip]]/tab-strip-row:@max-[203px]/tab-strip:hidden"
        >
          <X className="size-4 @min-[481px]/tab-strip:size-3.5" />
          <span className="text-[12px] font-medium @max-[480px]/tab-strip:hidden">
            {closeLabel}
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {closeLabel}
      </TooltipContent>
    </Tooltip>
  )
}
