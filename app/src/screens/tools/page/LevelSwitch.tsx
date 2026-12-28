// The three-way switch for when the agent may use an action: Always allow, Ask first or Block, as a radio group. One Tab
// stop; the arrow keys, Home and End move between the three and Space or Enter picks, so passing over a level never saves
// it. Each choice's name shows in a tooltip, with why when it can't be picked here (it stays reachable, so the reason is
// heard too). A Member, and an action nobody can set now, gets `LevelText` instead: the same words with nothing to press.
import { cn } from '@/lib/utils'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Icon } from '../../../ui'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import { LEVEL_TONE, LEVELS, levelLook } from './levels'
import type { GroupLevel, Level } from './levels'

const ON: Readonly<Record<Level, string>> = { allow: 'data-[state=on]:text-success-text', approve: '', blocked: 'data-[state=on]:text-destructive-text' }

/** What a choice's tooltip says beyond its name, and whether it can't be picked here. */
export type LevelNotes = Partial<Record<Level, { tip: string; off?: boolean }>>

export function LevelSwitch({ value, label, busy, onPick, notes, describedBy }: {
  /** Mixed marks none of the three. */
  value: GroupLevel; label: string; busy: boolean; onPick: (l: Level) => void; notes?: LevelNotes | undefined
  describedBy?: string | undefined
}) {
  const heldBack = (l: Level) => notes?.[l]?.off === true
  // Radix answers '' when the picked one is pressed again: a level always holds.
  const pick = (v: string) => { const l = LEVELS.find(x => x.level === v)?.level; if (l !== undefined && l !== value && !busy && !heldBack(l)) onPick(l) }
  return (
    <ToggleGroup type="single" value={value === 'mixed' ? '' : value} onValueChange={pick} aria-label={label} aria-describedby={describedBy} data-level={value} className="flex-none">
      {LEVELS.map(l => (
        <Tooltip key={l.level}>
          <TooltipTrigger asChild>
            {/* The trigger passes its own data-state down, which would win over the item's on or off: stated here. */}
            <ToggleGroupItem value={l.level} data-state={value === l.level ? 'on' : 'off'} aria-label={l.label} aria-disabled={busy || (heldBack(l.level) && value !== l.level) || undefined}
              className={cn('h-7 w-9 p-0', ON[l.level], heldBack(l.level) && value !== l.level && 'cursor-default text-faint hover:text-faint')}>
              <Icon name={l.icon} size={18} />
            </ToggleGroupItem>
          </TooltipTrigger>
          <TooltipContent className="max-w-64" collisionPadding={16}>{notes?.[l.level]?.tip ?? l.label}</TooltipContent>
        </Tooltip>
      ))}
    </ToggleGroup>
  )
}

/** A level nobody sets here: its icon and name, where the switch would be. */
export function LevelText({ level }: { level: GroupLevel }) {
  const look = levelLook(level)
  return <span data-level={level} className="flex flex-none items-center gap-1.5 text-sm"><Icon name={look.icon} size={18} className={cn('flex-none', LEVEL_TONE[level])} />{look.label}</span>
}
