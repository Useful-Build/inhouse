// When Message Scroller may follow the end of a chat (U-02, option A). At rest it follows as it always has (a chat that
// fits opens at its end and stays there; the reader at the end is kept there). From the moment an answer goes live, through
// its words' reveal and the layout after it, it doesn't, until the reader is back at the very end (no room held under a
// pinned question) or taps Jump to latest at rest. Turned off only for the live answer, it came back while the last words
// were still being revealed and jumped to the end, and following left on from before the answer (a reload mid-turn, a Retry
// that adds no question) hid Jump to latest and snapped to the end when the answer ended.
import { useLayoutEffect, useRef } from 'react'
import type { RefObject } from 'react'

/** Message Scroller's own edge (its default `scrollEdgeThreshold`): this close to the end counts as at the end. */
export const EDGE_PX = 8

/** Room held under a pinned question (Message Scroller's spacer): Message Scroller is keeping that question in place. */
const pinned = (vp: HTMLElement) => {
  const spacer = vp.querySelector<HTMLElement>('[data-message-scroller-spacer]')
  return !!spacer && !spacer.hidden && spacer.offsetHeight > 0
}

/** At the very end: nothing below the view, and no room held under a pinned question. */
export function atEndOf(vp: HTMLElement): boolean {
  return !pinned(vp) && vp.scrollHeight - vp.scrollTop - vp.clientHeight <= EDGE_PX
}

/**
 * Rendered inside the thread's scroll frame. `setFollow` turns Message Scroller's following on and off: off when `hold`
 * comes on (an answer live or its words still coming), and off at rest when the reader takes over (a wheel or touch, or
 * `holdView` when something opens, so the view holds instead of following it down); on again when, at rest, the view is
 * at the very end (the reader scrolled there, Jump to latest took them there, or the answer ended with them there).
 */
export function FollowGate({ hold, viewport, setFollow }: { hold: boolean; viewport: RefObject<HTMLDivElement | null>; setFollow: (on: boolean) => void }) {
  const holding = useRef(hold)
  const was = useRef(hold)
  useLayoutEffect(() => {
    holding.current = hold
    const rose = hold && !was.current, fell = !hold && was.current
    was.current = hold
    const vp = viewport.current
    if (!vp) throw new Error('FollowGate: the thread has no scroll box.')
    // While an answer is live the browser must not move the view: its scroll anchoring kept the live row's status line in
    // place and scrolled down with a Retry's notes and table (and with the layout at the turn's end). After the turn it
    // stays off until the reader acts (below): the fold and late figures are the app's to place, not the browser's.
    if (hold) vp.style.overflowAnchor = 'none'
    if (rose) {
      setFollow(false)
      // Following left on from before the answer (the reader was at the end) is Message Scroller's mode, not its prop:
      // the reader-takes-over signal ends it without moving the view. A question just pinned (its room held) is left be.
      if (!pinned(vp)) vp.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true }))
    }
    if (fell && atEndOf(vp)) setFollow(true)
  }, [hold, viewport, setFollow])
  useLayoutEffect(() => {
    const vp = viewport.current
    if (!vp) throw new Error('FollowGate: the thread has no scroll box.')
    // At rest the browser's anchoring keeps the reader's place when rows above grow (diagrams drawing, lazy images,
    // earlier messages rendering after Message Scroller's one-shot restore). Back on with the reader's own input (wheel,
    // touch, key, pointer); FollowGate's own wheel on rise comes while `holding` and does nothing here.
    const resume = () => { if (!holding.current) vp.style.overflowAnchor = '' }
    const tookOver = () => { if (!holding.current) setFollow(false); resume() }
    // A wheel down while already at the very end moves nothing, so no scroll event comes to turn following back on: look
    // again once the frame has painted. A wheel up that has not moved the view yet is left off (it is the reader leaving); a sideways one (no deltaY) moves
    // nothing vertically, so it counts like a wheel down.
    const wheel = (e: Event) => {
      tookOver()
      if (!(e instanceof WheelEvent) || e.deltaY < 0 || holding.current) return
      frame = requestAnimationFrame(() => { frame = 0; if (!holding.current && atEndOf(vp)) setFollow(true) })
    }
    const onScroll = () => { if (!holding.current && atEndOf(vp)) setFollow(true) }
    let frame = 0
    vp.addEventListener('wheel', wheel, { passive: true })
    vp.addEventListener('touchmove', tookOver, { passive: true })
    vp.addEventListener('scroll', onScroll, { passive: true })
    vp.addEventListener('keydown', resume)
    vp.addEventListener('pointerdown', resume)
    return () => {
      vp.removeEventListener('wheel', wheel)
      if (frame) cancelAnimationFrame(frame)
      vp.removeEventListener('touchmove', tookOver)
      vp.removeEventListener('scroll', onScroll)
      vp.removeEventListener('keydown', resume)
      vp.removeEventListener('pointerdown', resume)
    }
  }, [viewport, setFollow])
  return null
}
