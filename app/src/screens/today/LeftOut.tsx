// "Left out by your rule: 2 late orders": what the team's rules left out of the shown check, a press from the rules
// (overlays/CheckRules.tsx). A red problem's part says urgent and comes first. Loaded only when a rule left something out.
import { leftOutLine, type LeftOutCount } from '../../../shared/contract/today-reasons'
import { useUi } from '../../state/store'
import { cn } from '@/lib/utils'

export function LeftOut({ all }: { all: readonly LeftOutCount[] }) {
  const line = leftOutLine(all)
  return line && (
    <button type="button" data-left-out={line.urgent ? 'urgent' : 'calm'} aria-haspopup="dialog" onClick={() => useUi.getState().openPop('rules')}
      className={cn('ellipsis min-w-0 py-1 font-medium underline decoration-border-strong underline-offset-3 hover:decoration-current', line.urgent ? 'text-destructive-text' : 'text-foreground-2')}>
      {line.text}
    </button>
  )
}
