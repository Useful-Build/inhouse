// The demo switches' button, in the top bar: dev builds, or any build opened with ?demo. The panel it opens is
// DevSwitcher.tsx, which loads on first open.
import { useUi } from '../state/store'
import { Icon } from '../ui'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { demoEnabled } from './demo'

/** The dashed circle that opens the switches. It sits in the top bar, so it never covers a page's controls. */
export function DemoButton() {
  const open = useUi(s => s.demoOpen)
  const scenario = useUi(s => s.scenario)
  const patch = useUi(s => s.patch)
  if (!demoEnabled()) return null
  // While the panel is open its own close button is the control; keep the slot so the bar doesn't shift.
  if (open) return <span aria-hidden="true" className="size-7.5 flex-none" />
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" onClick={() => patch({ demoOpen: true })} aria-label={`Demo switches: ${scenario}`}
          className="flex size-7.5 flex-none items-center justify-center rounded-full border border-dashed border-border-strong bg-card/85 text-foreground-3">
          <Icon name="tune" size={15} />
        </button>
      </TooltipTrigger>
      <TooltipContent>Demo switches · {scenario}</TooltipContent>
    </Tooltip>
  )
}
