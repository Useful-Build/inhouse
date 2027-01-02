// A sidebar group that folds: its heading is the button, and whether it's open is kept in this browser, as the collapsed
// sidebar is (state/store-navigation.ts).
import { useState } from 'react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Icon } from '../ui'
import { TAP_ROW } from '../ui/fields'
import { Fold } from '../ui/fold'

export type SideGroup = 'pinned' | 'recent'
const key = (group: SideGroup) => `inhouse.ui.sideFold.${group}.v1`

/** Open unless this person folded it here. Blocked storage means open. */
const load = (group: SideGroup): boolean => {
  try { return localStorage.getItem(key(group)) !== 'folded' } catch { return true }
}

export function useSideFold(group: SideGroup): { open: boolean; toggle: () => void } {
  const [open, setOpen] = useState(() => load(group))
  const toggle = () => {
    setOpen(!open)
    try { localStorage.setItem(key(group), open ? 'folded' : 'open') }
    catch (e) { console.warn('Inhouse: could not save the folded sidebar group.', e) }
  }
  return { open, toggle }
}

/**
 * `summary` is what a folded group still has to say; it sits at the heading's right end. `empty`: nothing is under the
 * heading, so it can't be pressed: a fold saved then would hide the rows that arrive later.
 */
export function SideGroupHeading({ group, labelId, label, open, onToggle, summary, phone, empty }: {
  group: SideGroup; labelId?: string; label: string; open: boolean; onToggle: () => void; summary?: ReactNode; phone: boolean; empty?: boolean
}) {
  return (
    <button type="button" aria-expanded={open} aria-controls={`side-${group}-rows`} onClick={onToggle} disabled={empty}
      className={cn('mt-4 box-border flex h-7 w-full flex-none items-center gap-0.75 rounded-lg px-2.5 text-left text-sm font-medium text-muted-foreground transition-colors enabled:hover:text-foreground', phone && TAP_ROW)}>
      <span id={labelId}>{label}</span>
      <Icon name="expand_more" size={16} className={cn('text-faint transition-transform motion-reduce:transition-none', !open && '-rotate-90')} />
      {!open && summary}
    </button>
  )
}

/** The folding rows. Their focus rings are drawn inside them, since the fold clips whatever hangs past its edge. */
export function SideGroupRows({ group, open, children }: { group: SideGroup; open: boolean; children: ReactNode }) {
  return (
    <div id={`side-${group}-rows`} className="flex-none">
      <Fold open={open}><div className="flex flex-col [&_:focus-visible]:-outline-offset-2">{children}</div></Fold>
    </div>
  )
}

/** What folded Recent Tasks hides that needs the person: an answer not read yet, and tasks waiting on them. */
export function HiddenMarks({ unread, needs }: { unread: boolean; needs: number }) {
  if (!unread && needs === 0) return null
  return (
    <span className="ml-auto flex flex-none items-center gap-1.75 text-xs text-warning-text">
      {unread && <><span aria-hidden="true" data-hidden-unread className="size-1.5 rounded-full bg-brand" /><span className="sr-only">New answer</span></>}
      {needs > 0 && <span>{needs} {needs === 1 ? 'needs' : 'need'} you</span>}
    </span>
  )
}
