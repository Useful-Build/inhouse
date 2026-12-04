// Keeps the answer card still when its turn ends (U-02, chat bubbles option B). At turn end the notes above the last text part
// fold into the steps row and the row itself appears, so what sits above the card changes height in one commit. Before that
// commit paints, this moves the view by exactly that change, so the card's top stays where the reader saw it; the rows above
// it slide into place instead (skipped for reduced motion). Message Scroller owns the scrolling: the move goes through its
// own `scrollToMessage`, which makes room below when needed and stops it pinning the question back to the top.
import { useLayoutEffect, useRef } from 'react'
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
  const prev = useRef<{ cardId: string; ended: boolean; offset: number; scrollTop: number } | null>(null)
  // Room made above the first question when the card had to stay lower than the top allows.
  const pad = useRef(0)

  useLayoutEffect(() => {
    const vp = viewport.current
    const card = target && vp ? vp.querySelector<HTMLElement>(`[data-part-id="${CSS.escape(target.cardId)}"]`) : null
    if (!vp || !target || !card) { prev.current = null; return }
    const offsetOf = (el: HTMLElement) => el.getBoundingClientRect().top - vp.getBoundingClientRect().top + vp.scrollTop
    const p = prev.current
    const offset = offsetOf(card)
    prev.current = { cardId: target.cardId, ended: target.ended, offset, scrollTop: vp.scrollTop }
    if (!p || p.cardId !== target.cardId || p.ended || !target.ended) return
    const delta = offset - p.offset
    if (Math.abs(delta) < 0.5) return
    // Where the card was on screen. Below the view it is not what the reader is looking at: leave the view alone.
    const was = p.offset - p.scrollTop
    if (was > vp.clientHeight) return
    const row = vp.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(target.rowId)}"]`)
    const log = row?.parentElement
    if (!row || !log) return
    let want = p.scrollTop + delta
    if (want < 0) {
      // The view can't scroll above the top: room goes above the first row instead, so the card still stays put.
      pad.current += -want
      log.style.paddingTop = `${pad.current}px`
      want = 0
    }
    // Message Scroller lines the row up `scrollMargin` below the content's padding: pick the margin that lands on `want`.
    const padStart = parseFloat(getComputedStyle(log).paddingTop) || 0
    scrollToMessage(target.rowId, { align: 'start', behavior: 'auto', scrollMargin: offsetOf(row) - padStart - want })
    prev.current = { cardId: target.cardId, ended: true, offset: offsetOf(card), scrollTop: vp.scrollTop }
    if (reduced()) return
    // Everything above the card moved by -delta on screen: each slides in from where it was, the steps row fading in.
    const top = vp.getBoundingClientRect().top
    const slide = (el: Element) => {
      if (!(el instanceof HTMLElement) || typeof el.animate !== 'function') return
      const steps = el.hasAttribute('data-steps')
      el.animate(steps ? [{ transform: `translateY(${delta}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }] : [{ transform: `translateY(${delta}px)` }, { transform: 'none' }], { duration: SLIDE_MS, easing: SLIDE_EASE })
    }
    for (let el = card.previousElementSibling; el; el = el.previousElementSibling) slide(el)
    for (let el = row.previousElementSibling; el; el = el.previousElementSibling) {
      if (el.getBoundingClientRect().bottom < top - Math.abs(delta)) break
      slide(el)
    }
  })

  // The room above the first question goes when a new question comes (it settles at the top on its own, so nothing jumps).
  const rowId = target?.rowId
  useLayoutEffect(() => {
    if (pad.current === 0) return
    const log = viewport.current?.querySelector<HTMLElement>('[role=log]')
    if (log) log.style.paddingTop = ''
    pad.current = 0
  }, [rowId, viewport])
  return null
}
