// Keeps the answer card still when its turn ends (U-02, chat bubbles option B). At turn end the notes above the last text part
// fold into the steps row and the row itself appears, so what sits above the card changes height in one commit. Before that
// commit paints, this moves the view by exactly that change, so the card's top stays where the reader saw it; the rows above
// it slide into place instead (skipped for reduced motion). Near the top of a new chat the view can't scroll far enough: the
// card then slides from where it was to its new place, the same way (no room is added above the first question). Message
// Scroller owns the scrolling: the move goes through its own `scrollToMessage`, which makes room below when needed and stops
// it pinning the question back to the top.
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { RefObject } from 'react'
import { useMessageScroller } from '@/components/ui/message-scroller'

const SLIDE_MS = 280
const SLIDE_EASE = 'cubic-bezier(0.2, 0, 0, 1)'

/** The newest turn's answer card: `cardId` its element's `data-part-id`, `rowId` its thread row, `ended` once the turn is over. */
export interface FoldTarget { rowId: string; cardId: string; ended: boolean }

const reduced = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Rendered inside ThreadScroller. Runs after every commit of the thread; acts only on the commit where `target` ends. */
export function FoldHold({ target, viewport }: { target: FoldTarget | null; viewport: RefObject<HTMLDivElement | null> }) {
  const { scrollToMessage } = useMessageScroller()
  const prev = useRef<{ cardId: string; ended: boolean; offset: number } | null>(null)
  // Where the view is scrolled to now. It moves between commits with no render of the thread (Message Scroller following the
  // words as they show, the reader scrolling up), so a value read at the last commit would be stale by the turn's end.
  const top = useRef(0)
  useEffect(() => {
    const vp = viewport.current
    if (!vp) return
    top.current = vp.scrollTop
    const onScroll = () => { top.current = vp.scrollTop }
    vp.addEventListener('scroll', onScroll, { passive: true })
    return () => vp.removeEventListener('scroll', onScroll)
  }, [viewport])

  useLayoutEffect(() => {
    const vp = viewport.current
    const card = target && vp ? vp.querySelector<HTMLElement>(`[data-part-id="${CSS.escape(target.cardId)}"]`) : null
    if (!vp || !target || !card) { prev.current = null; return }
    const offsetOf = (el: HTMLElement) => el.getBoundingClientRect().top - vp.getBoundingClientRect().top + vp.scrollTop
    const p = prev.current
    const offset = offsetOf(card)
    prev.current = { cardId: target.cardId, ended: target.ended, offset }
    if (!p || p.cardId !== target.cardId || p.ended || !target.ended) return
    const delta = offset - p.offset
    if (Math.abs(delta) < 0.5) return
    // Where the card was on screen. Below the view it is not what the reader is looking at: leave the view alone.
    const before = top.current
    const was = p.offset - before
    if (was > vp.clientHeight) return
    const row = vp.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(target.rowId)}"]`)
    const log = row?.parentElement
    if (!row || !log) return
    // The view can't scroll above the top: there the card moves instead (it slides, below).
    const want = Math.max(0, before + delta)
    // Message Scroller lines the row up `scrollMargin` below the content's padding: pick the margin that lands on `want`.
    const padStart = parseFloat(getComputedStyle(log).paddingTop) || 0
    scrollToMessage(target.rowId, { align: 'start', behavior: 'auto', scrollMargin: offsetOf(row) - padStart - want })
    top.current = vp.scrollTop
    const now = offsetOf(card)
    prev.current = { cardId: target.cardId, ended: true, offset: now }
    if (reduced()) return
    // How far each moved on screen: the card by `cardShift` (none when held), the rows above the turn by `scrolled`, and
    // what sits above the card in its own row by `cardShift - delta`. Each slides in from where it was, the steps row fading in.
    const cardShift = now - vp.scrollTop - was
    const scrolled = vp.scrollTop - before
    const slide = (el: Element, from: number) => {
      if (!(el instanceof HTMLElement) || typeof el.animate !== 'function') return
      const fade = el.hasAttribute('data-steps')
      if (!fade && Math.abs(from) < 0.5) return
      el.animate(fade ? [{ transform: `translateY(${from}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }] : [{ transform: `translateY(${from}px)` }, { transform: 'none' }], { duration: SLIDE_MS, easing: SLIDE_EASE })
    }
    slide(card, -cardShift)
    for (let el = card.previousElementSibling; el; el = el.previousElementSibling) slide(el, delta - cardShift)
    const viewTop = vp.getBoundingClientRect().top
    for (let el = row.previousElementSibling; el; el = el.previousElementSibling) {
      if (el.getBoundingClientRect().bottom < viewTop - Math.abs(scrolled)) break
      slide(el, scrolled)
    }
  })
  return null
}
