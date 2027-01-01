import { cn } from '@/lib/utils'
import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@/components/ui/dropdown-menu'
import type { ThinkingMode } from '../agent/types'
import { runsOn } from '../state/derive'
import { Icon } from '../ui'
import { OWN_MARK } from './menu-mark'

/** The model choices, in the model menu and, on a phone, in "+". */
export function ModelItems({ modes, sel, onPick }: { modes: ThinkingMode[]; sel: string; onPick: (id: string) => void }) {
  return (
    <DropdownMenuRadioGroup aria-label="Model" value={sel} onValueChange={onPick}>
      {modes.map(m => (
        <DropdownMenuRadioItem key={m.id} value={m.id} disabled={!m.on} className={cn(OWN_MARK, 'py-2')}>
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline justify-between gap-3">
              <span className="text-base font-medium">{m.label}</span>{' '}
              <span className="text-xs whitespace-nowrap text-muted-foreground">{runsOn(m)}</span>
            </span>
            <span className="block text-xs text-muted-foreground">{m.on ? m.sub : 'Switched off by your Admin'}</span>
          </span>
          {/* Its room is kept on every row, so what each runs on lines up. */}
          <Icon name="check" size={18} className={cn('text-foreground', sel !== m.id && 'invisible')} />
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  )
}
