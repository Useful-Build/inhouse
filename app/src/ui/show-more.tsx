// A long list shows its first page and the rest on demand: the next ten, or all of them once fewer than twenty wait.
// Where the server pages the list, "Load more" reads the next page once everything held is shown.
import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '.'
import { cn } from '@/lib/utils'
import { fmtCount } from '../lib/format'
import { display } from '../state/display'

export const REVEAL_PAGE = 10

/** What the button does next: how many the list shows after it, and its words. */
export function nextReveal(count: number, total: number): { to: number; label: string } | null {
  const hidden = total - count
  if (hidden <= 0) return null
  return hidden < 2 * REVEAL_PAGE
    ? { to: total, label: `Show all ${fmtCount(total, display())}` }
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
}

/**
 * The first page of `items`. Each item's focusable element carries `data-reveal`, so focus lands on the first newly shown
 * one. A change of `resetKey` (a search, a filter) starts from the first page again.
 */
export function useReveal<T, E extends HTMLElement = HTMLDivElement>(items: readonly T[], { resetKey = '', first = REVEAL_PAGE, load }: {
  resetKey?: string
  first?: number
  /** Reads the server's next page; given only while there is one. */
  load?: () => Promise<void>
} = {}): Reveal<T, E> {
  const [state, setState] = useState({ key: resetKey, count: first })
  const [busy, setBusy] = useState(false)
  if (state.key !== resetKey) setState({ key: resetKey, count: first })
  const count = state.key === resetKey ? state.count : first
  const box = useRef<E>(null)
  const focusAt = useRef<number | null>(null)
  // A page read from the server arrives after the press, so the target is waited for, not assumed.
  useLayoutEffect(() => {
    if (focusAt.current === null) return
    const el = box.current?.querySelectorAll<HTMLElement>('[data-reveal]')[focusAt.current]
    if (!el) return
    focusAt.current = null
    el.focus()
  })
  const next = nextReveal(count, items.length)
  const press = () => {
    if (next) {
      focusAt.current = count
      // "Show all" stays all: a row that returns (an Undo) must not hide the last one again.
      setState({ key: resetKey, count: next.to === items.length ? Infinity : next.to })
      return
    }
    if (!load || busy) return
    focusAt.current = items.length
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
  }
}

export function ShowMore({ of, className }: { of: { button: Reveal<unknown, HTMLElement>['button'] }; className?: string }) {
  const b = of.button
  if (!b) return null
  return (
    <div className={cn('mt-2 flex justify-center', className)}>
      <Button variant="outline" size="sm" data-show-more disabled={b.busy} onClick={b.press}>{b.label}</Button>
    </div>
  )
}
