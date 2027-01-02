// The dropdown, on the shadcn Select. Keyboard, focus and roles come from there. Its own file, apart from fields.tsx,
// because only lazy screens (Settings, Usage, Library) use it: Radix Select stays out of Today's first load.
import { useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Select as UiSelect, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { useUi } from '../state/store'
import { Icon } from '.'

// A row is 32px on a computer; a phone keeps the base's 36px and text size, since rows are tapped there. `place` counts on both.
const ITEM = 'rounded-md data-[state=checked]:font-medium'
// The base's trigger always ends in its own arrow.
const OWN_ARROW = '[&>span:last-child]:hidden'
const ITEM_DESKTOP = 'min-h-8 py-1 text-sm'

/** The box a dropdown has to fit in: its nearest scrolling ancestor (the window is always a limit too). */
function scrollAreaOf(el: HTMLElement | null) {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY
    if (o === 'auto' || o === 'scroll') return p
  }
  return null
}

/**
 * A dropdown: a combobox that opens a listbox below it, or above it when there is more room there, kept inside its
 * scroll area and the window. Up and Down move, Home and End jump, typing jumps to a match, Enter or Space picks,
 * Escape closes, and focus goes back to the button. Typing on the closed button does nothing (Radix would pick a
 * match straight away), and Escape in the open list stays with the list.
 */
export function Select({ value, options, onChange, label, disabled, size = 'default', align = 'right', minWidth = 150, className, display, placeholder = 'Choose one', blocked, notes, drawn, down }: {
  value: string; options: string[]; onChange: (v: string) => void; label: string; disabled?: boolean; /** `sm` is 32px, in a settings row. */ size?: 'default' | 'sm'; align?: 'left' | 'right'; minWidth?: number; className?: string
  /** What the button says when that isn't the value's own name ("Choose a channel" before one is picked). The list still offers the options. */
  display?: string
  /** What the button draws for the value, when that's more than its words. Its name stays the words. */
  drawn?: ReactNode
  /** One arrow down instead of the up and down pair, for a button that says more than a plain value. */
  down?: boolean
  /** What an empty value (`''`) shows, in the muted placeholder colour, instead of a blank button. */
  placeholder?: string
  /** Options shown but not pickable, each with why. */
  blocked?: Readonly<Record<string, string>>
  /** A quieter line under an option, by its name. */
  notes?: Readonly<Record<string, string>>
}) {
  const phone = useUi(s => s.phone)
  const row = cn(ITEM, !phone && ITEM_DESKTOP)
  const trigger = useRef<HTMLButtonElement>(null)
  const [area, setArea] = useState<HTMLElement | null>(null)
  const [up, setUp] = useState(false)
  // The saved value can be one the list no longer has: show it, and let it be picked again by keeping it listed first.
  const items = !value || options.includes(value) ? options : [value, ...options]
  // Open upward when the list would run off the bottom of its scroll area or the window and there is more room above.
  // (Radix caps the list to the room on its side, so it would never flip by itself.)
  const place = () => {
    const el = scrollAreaOf(trigger.current)
    const r = trigger.current?.getBoundingClientRect()
    setArea(el)
    if (!r) return
    const a = el?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight }
    const need = Math.min(288, items.length * ((phone ? 36 : 32) + (notes ? 16 : 0)) + 10)
    const below = Math.min(window.innerHeight, a.bottom) - r.bottom - 12
    const above = r.top - Math.max(0, a.top) - 12
    setUp(below < need && above > below)
  }
  return (
    <UiSelect value={value} disabled={disabled}
      onValueChange={v => { if (v !== value) onChange(v) }}
      onOpenChange={open => { if (open) place() }}>
      {/* disabled:opacity-100 cancels ui-base's fade: a locked Select keeps its look, like every non-primary button. */}
      <SelectTrigger ref={trigger} size={size} aria-label={`${label}: ${display ?? (value || placeholder)}`} className={cn('max-w-full flex-none transition enabled:hover:bg-accent disabled:opacity-100 data-[size=sm]:text-sm data-[state=open]:border-border-strong! data-[state=open]:bg-accent data-[state=open]:shadow-none', down && OWN_ARROW, className)} style={{ minWidth }}
        // A printable key other than Space would pick a match while the list is closed. Radix skips its own handler when this one prevents it.
        onKeyDown={e => { if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) e.preventDefault() }}>
        {/* Radix shows the placeholder, never the children, while the value is empty, so an empty value's `display` goes there. */}
        <SelectValue placeholder={display ?? placeholder}>{drawn ?? display ?? (value || undefined)}</SelectValue>
        {down && <Icon name="expand_more" size={16} className="text-muted-foreground" />}
      </SelectTrigger>
      <SelectContent aria-label={label}
        // Radix hears Escape on the document in the capture phase; stopping it there keeps it from the App's own Escape
        // (close every overlay), as the old listbox did.
        onEscapeKeyDown={e => e.stopPropagation()}
        side={up ? 'top' : 'bottom'} align={align === 'right' ? 'end' : 'start'} collisionBoundary={area} collisionPadding={{ top: 12, bottom: 12, left: 8, right: 8 }}
        // It opens from the trigger's side (ui-base cuts the motion short under reduced motion). It closes at once: Radix Select unmounts the list as it closes, so there is nothing to fade.
        className="max-h-select-height max-w-select-menu animate-in rounded-xl dark:border-input duration-120 ease-out fade-in-0 zoom-in-98 data-[side=bottom]:slide-in-from-top-1 data-[side=top]:slide-in-from-bottom-1 *:data-radix-select-viewport:scroll-my-1 *:data-radix-select-viewport:p-1">
        {items.map(t => {
          const why = blocked !== undefined && Object.hasOwn(blocked, t) ? blocked[t] : undefined
          const note = notes !== undefined && Object.hasOwn(notes, t) ? notes[t] : undefined
          return why === undefined ? <SelectItem key={t} value={t} className={row}>{t}{note !== undefined && <span className="block text-xs font-normal text-muted-foreground">{note}</span>}</SelectItem>
            : <SelectItem key={t} value={t} disabled className={cn(row, 'text-muted-foreground data-[disabled]:opacity-100')}>{t}<span className="block text-xs">{why}</span></SelectItem>
        })}
      </SelectContent>
    </UiSelect>
  )
}
