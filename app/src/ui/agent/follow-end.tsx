// Following the end of a chat at rest (U-02, option A). Message Scroller's own following is never on (ThreadScroller): turned
// on and off around a live answer it stayed on from before the answer (a reload mid-turn, a Retry that adds no new question)
// or came back while the last words were still being revealed, and jumped the view to the end. This follows only at rest,
// only when the reader is at the very end (no room held under a pinned question), and never while `hold` is on.
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { RefObject } from 'react'
import { useMessageScroller } from '@/components/ui/message-scroller'

/** Message Scroller's own edge (its default `scrollEdgeThreshold`): this close to the end counts as at the end. */
export const EDGE_PX = 8

/** Room held under a pinned question (Message Scroller's spacer): Message Scroller is keeping that question in place. */
const pinned = (vp: HTMLElement) => {
  const spacer = vp.querySelector<HTMLElement>('[data-message-scroller-spacer]')
  return !!spacer && !spacer.hidden && spacer.offsetHeight > 0
}

/** At the very end: nothing below the view, and no room held under a pinned question (its spacer). */
export function atEndOf(vp: HTMLElement): boolean {
  return !pinned(vp) && vp.scrollHeight - vp.scrollTop - vp.clientHeight <= EDGE_PX
}

type ScrollToEnd = ReturnType<typeof useMessageScroller>['scrollToEnd']

/**
 * Watches the thread's size. When it changes and the reader was at the end, at rest, the view goes to the new end. While
 * `hold` is on (an answer live or its words still coming) it only notes where the reader is. A wheel or touch on the view
 * (the reader's own, or `holdView` when something opens) stops following until the reader scrolls to the end again.
 */
export function Follow({ hold, viewport, scrollToEnd }: { hold: boolean; viewport: RefObject<HTMLDivElement | null>; scrollToEnd: ScrollToEnd }) {
  const holding = useRef(hold)
  useLayoutEffect(() => { holding.current = hold }, [hold])
  useEffect(() => {
    const vp = viewport.current
    const content = vp?.firstElementChild
    if (!vp || !content) throw new Error('Follow: the thread has no scroll box or content to watch.')
    if (typeof ResizeObserver === 'undefined') return
    let atEnd = atEndOf(vp)
    const onScroll = () => { atEnd = atEndOf(vp) }
    const tookOver = () => { atEnd = false }
    // Room under a pinned question is never collapsed: Message Scroller adds it a frame after a size change (a taller
    // view, a chat opened at its last question), so "at the end" seen before it is read again on every change.
    const ro = new ResizeObserver(() => {
      if (!holding.current && atEnd && !pinned(vp) && !atEndOf(vp)) {
        scrollToEnd()
        return
      }
      atEnd = atEndOf(vp)
    })
    ro.observe(content)
    ro.observe(vp)
    vp.addEventListener('scroll', onScroll, { passive: true })
    vp.addEventListener('wheel', tookOver, { passive: true })
    vp.addEventListener('touchmove', tookOver, { passive: true })
    return () => {
      ro.disconnect()
      vp.removeEventListener('scroll', onScroll)
      vp.removeEventListener('wheel', tookOver)
      vp.removeEventListener('touchmove', tookOver)
    }
  }, [viewport, scrollToEnd])
  return null
}

/** Rendered inside ThreadScroller, after the viewport. */
export function FollowEnd({ hold, viewport }: { hold: boolean; viewport: RefObject<HTMLDivElement | null> }) {
  const { scrollToEnd } = useMessageScroller()
  return <Follow hold={hold} viewport={viewport} scrollToEnd={scrollToEnd} />
}
