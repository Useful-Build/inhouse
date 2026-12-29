// A long list shows its first page and the rest on demand: the next fifteen, or all of them once fewer than thirty wait.
// Where the server pages the list, "Load more" reads the next page once everything held is shown.
import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '.'
import { cn } from '@/lib/utils'
import { fmtCount } from '../lib/format'
import { display } from '../state/display'

export const REVEAL_PAGE = 15

/** What the button does next: how many the list shows after it, and its words. `more`: the server holds more than `total`. */
export function nextReveal(count: number, total: number, more = false): { to: number; label: string } | null {
  const hidden = total - count
  if (hidden <= 0) return null
  return hidden < 2 * REVEAL_PAGE
    ? { to: total, label: more ? `Show ${fmtCount(hidden, display())} more` : `Show all ${fmtCount(total, display())}` }
    : { to: count + REVEAL_PAGE, label: `Show ${REVEAL_PAGE} more` }
}

/** "Select all" picks the whole list, so it says how many when some of them aren't showing. */
export const selectAllWords = (total: number, shown: number) => total > shown ? `Select all ${fmtCount(total, display())}` : 'Select all'

export interface Reveal<T, E extends HTMLElement> {
  shown: readonly T[]
  /** On the element that holds the items. */
  box: React.RefObject<E | null>
  /** Null when there's nothing more to show or read. */
  button: { label: string; busy: boolean; press: () => void } | null
  /** Whether the last read from the server added nothing to this list; null for a list that has never had more there. */
  missed: boolean | null
}

/**
 * The first page of `items`. Each item's focusable element carries `data-reveal`, so focus lands on the first newly shown
 * one. A change of `resetKey` (a search, a filter) starts from the first page again. The item at `through`, when there is
 * one, shows even if it's past the page, and stays shown.
 */
export function useReveal<T, E extends HTMLElement = HTMLDivElement>(items: readonly T[], { resetKey = '', first = REVEAL_PAGE, through = -1, load }: {
  resetKey?: string
  first?: number
  through?: number
  /** Reads the server's next page; given only while there is one. */
  load?: () => Promise<void>
} = {}): Reveal<T, E> {
  const [state, setState] = useState({ key: resetKey, count: first })
  const [busy, setBusy] = useState(false)
  /** How many items there were when a read added none. */
  const [missedAt, setMissedAt] = useState<number | null>(null)
  const count = Math.max(state.key === resetKey ? state.count : first, through + 1)
  if (state.key !== resetKey) setMissedAt(null)
  if (state.key !== resetKey || state.count !== count) setState({ key: resetKey, count })
  const [served, setServed] = useState(load !== undefined)
  if (load && !served) setServed(true)
  const box = useRef<E>(null)
  const focusAt = useRef<{ index: number; key: string } | null>(null)
  // A page read from the server arrives after the press, so the target is waited for, not assumed. It's given up when
  // the search changes or the read ends without it, or focus would jump there later, out of the search box.
  useLayoutEffect(() => {
    const target = focusAt.current
    if (target === null) return
    if (target.key === resetKey) {
      const el = box.current?.querySelectorAll<HTMLElement>('[data-reveal]')[target.index]
      // A read takes a while: someone who has moved on since pressing keeps their place.
      const at = document.activeElement
      if (el) { if (at === document.body || at?.hasAttribute('data-show-more')) el.focus() }
      else if (busy) return
      else setMissedAt(items.length)
    }
    focusAt.current = null
  })
  const next = nextReveal(count, items.length, load !== undefined)
  const press = () => {
    if (next) {
      focusAt.current = { index: count, key: resetKey }
      // "Show all" stays all: a row that returns (an Undo) must not hide the last one again.
      setState({ key: resetKey, count: next.to === items.length ? Infinity : next.to })
      return
    }
    if (!load || busy) return
    focusAt.current = { index: items.length, key: resetKey }
    setMissedAt(null)
    setState({ key: resetKey, count: items.length + REVEAL_PAGE })
    setBusy(true)
    load().catch((e: unknown) => {
      focusAt.current = null
      console.warn('Inhouse: could not read more.', e)
    }).finally(() => setBusy(false))
  }
  return {
    shown: items.slice(0, count),
    box,
    button: next ? { label: next.label, busy: false, press } : load ? { label: 'Load more', busy, press } : null,
    missed: served ? missedAt === items.length : null,
  }
}

export function ShowMore({ of, className }: { of: Pick<Reveal<unknown, HTMLElement>, 'button' | 'missed'>; className?: string }) {
  const b = of.button
  if (!b && of.missed === null) return null
  return (
    <div className={cn('mt-2 flex flex-col items-center gap-1.5', className)}>
      {/* Mounted before its words arrive, or a screen reader may not announce them. */}
      {of.missed !== null && <p role="status" className={of.missed ? 'm-0 text-sm text-muted-foreground' : 'sr-only'}>{of.missed ? 'No more matches in these lines' : ''}</p>}
      {/* Not `disabled` while it reads: the browser would drop its focus. A second press does nothing. */}
      {b && <Button variant="outline" size="sm" data-show-more aria-disabled={b.busy || undefined} onClick={e => { e.currentTarget.focus(); b.press() }}>{b.label}</Button>}
    </div>
  )
}
