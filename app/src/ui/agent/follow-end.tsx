// When Message Scroller may follow the end of a chat (U-02, option A). At rest it follows as it always has (a chat that
// fits opens at its end and stays there; the reader at the end is kept there). From the moment an answer goes live, through
// its words' reveal and the layout after it, it doesn't, until the reader is back at the very end (no room held under a
// pinned question) or taps Jump to latest at rest. Turned off only for the live answer, it came back while the last words
// were still being revealed and jumped to the end, and following left on from before the answer (a reload mid-turn, a Retry
// that adds no question) hid Jump to latest and snapped to the end when the answer ended.
//
// It also hands the view to the reader. Message Scroller (@shadcn/react 0.3.1) lets go of a pinned question only on its
// viewport's wheel, touch and scroll keys, and then keeps the room it held under the question as it was until the next
// question: a scrollbar drag, a script or a scroll key with the focus outside it left the question pinned (each new line
// of the answer snapped the view back to it), and after a wheel the answer grew past the view with blank room still under
// it. So FollowGate tells it of every take-over, and from then on gives the room back as far as it is below the view.
import { useLayoutEffect, useRef } from 'react'
import type { RefObject } from 'react'
import { useMessageScroller } from '@/components/ui/message-scroller'

/** Message Scroller's own edge (its default `scrollEdgeThreshold`): this close to the end counts as at the end. */
export const EDGE_PX = 8
/**
 * How far the turn before a pinned question peeks above it (Message Scroller's `scrollPreviousItemPeek`, its default,
 * passed by ThreadScroller): with no `scrollMargin`, the pin puts the question's top this far below the log's top padding.
 */
export const PIN_PEEK_PX = 64
/** Scroll positions round to device pixels: this close to the pin is at it. */
const PIN_SLOP_PX = 2
/** Message Scroller's scroll keys, which it hears as the reader's on its viewport. */
const SCROLL_KEYS = new Set(['ArrowDown', 'ArrowUp', 'End', 'Home', 'PageDown', 'PageUp', ' '])

const spacerOf = (vp: HTMLElement) => vp.querySelector<HTMLElement>('[data-message-scroller-spacer]')

/** Room held under a pinned question (Message Scroller's spacer): Message Scroller is keeping that question in place. */
const pinned = (vp: HTMLElement) => {
  const spacer = spacerOf(vp)
  return !!spacer && !spacer.hidden && spacer.offsetHeight > 0
}

/** At the very end: nothing below the view, and no room held under a pinned question. */
export function atEndOf(vp: HTMLElement): boolean {
  return !pinned(vp) && vp.scrollHeight - vp.scrollTop - vp.clientHeight <= EDGE_PX
}

/** The view is where Message Scroller's pin puts the newest question (or as near as the top of the thread lets it). */
function atPin(vp: HTMLElement, question: HTMLElement, log: HTMLElement): boolean {
  const line = (parseFloat(getComputedStyle(log).paddingTop) || 0) + PIN_PEEK_PX
  const top = question.getBoundingClientRect().top - vp.getBoundingClientRect().top
  return vp.scrollTop <= PIN_SLOP_PX ? top <= line + PIN_SLOP_PX : Math.abs(top - line) <= PIN_SLOP_PX
}

/**
 * Where a chat opens and follows to: the very end, or its newest question at the pin. A reader here hasn't scrolled away,
 * so coming back to the chat needs no place of theirs (view-memory.ts).
 */
export function atOpening(vp: HTMLElement): boolean {
  if (atEndOf(vp)) return true
  const question = vp.querySelector<HTMLElement>('[data-scroll-anchor="true"]')
  const log = spacerOf(vp)?.parentElement
  return !!question && !!log && atPin(vp, question, log)
}

/** Keys typed into a field edit it; they don't scroll the thread. */
const inField = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || !!t.closest('input, textarea, select'))

/**
 * Message Scroller hears the reader take over as a wheel on its viewport (it has no public call for it). `own` marks the
 * wheel as FollowGate's, so FollowGate's own listener doesn't take it for the reader's.
 */
function tell(vp: HTMLElement, own: { current: boolean }) {
  own.current = true
  try { vp.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true })) } finally { own.current = false }
}

/**
 * Rendered inside the thread's scroll frame. `setFollow` turns Message Scroller's following on and off: off when `hold`
 * comes on (an answer live or its words still coming), and off at rest when the reader takes over (a wheel or touch, or
 * `holdView` when something opens, so the view holds instead of following it down); on again when, at rest, the view is
 * at the very end (the reader scrolled there, Jump to latest took them there, or the answer ended with them there).
 * The reader takes over with a wheel, touch or scroll key, a pointer down in the scrollbar, or by moving the view off the
 * pin, or up off the very end at rest, any other way; a chat that mounts with its answer live is handed over once Message
 * Scroller has opened it.
 */
export function FollowGate({ hold, viewport, setFollow }: { hold: boolean; viewport: RefObject<HTMLDivElement | null>; setFollow: (on: boolean) => void }) {
  const { scrollToEnd, scrollToMessage } = useMessageScroller()
  const holding = useRef(hold)
  const was = useRef(hold)
  const mountedLive = useRef(hold)
  const own = useRef(false)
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
      // It is not the reader's: a send's question lands in this same commit and is pinned after it, and the reader hasn't
      // let it go (taken as theirs, the answer's first line gave its room back and released the pin).
      if (!pinned(vp)) tell(vp, own)
    }
    if (fell && atEndOf(vp)) setFollow(true)
  }, [hold, viewport, setFollow])
  useLayoutEffect(() => {
    const vp = viewport.current
    if (!vp) throw new Error('FollowGate: the thread has no scroll box.')
    /** The reader has the view: the room held under the question is theirs to have back. Until the next question. */
    let theirs = false
    let question: HTMLElement | null = null
    let scrolled = false
    let handOver = mountedLive.current
    /** The view's height when the last look found it at the pin, or null: a move off the pin is only read from there. */
    let pinnedAt: number | null = null
    /** Where the last look found the view at rest at the very end (its height and scroll), or null. */
    let endAt: { height: number; top: number } | null = null
    let frame = 0, look = 0
    // At rest the browser's anchoring keeps the reader's place when rows above grow (diagrams drawing, lazy images,
    // earlier messages rendering after Message Scroller's one-shot restore). Back on with the reader's own input (wheel,
    // touch, key, pointer); FollowGate's own wheels are not the reader's and leave it off.
    const resume = () => { if (!holding.current) vp.style.overflowAnchor = '' }
    const newest = () => vp.querySelector<HTMLElement>('[data-scroll-anchor="true"]')
    /** `heard`: Message Scroller heard it itself (a wheel or touch on its viewport). */
    const takeOver = (heard: boolean) => {
      if (!holding.current) setFollow(false)
      resume()
      // The question pinned now is the one let go, even when it came in this same frame.
      question = newest()
      theirs = true
      if (!heard) tell(vp, own)
      later()
    }
    /**
     * Gives back the room under the thread as far as it is below the view: the view doesn't move, and none is left once
     * the thread fills the view. Message Scroller sizes that room itself when it lines a row up: lined up where the view
     * already is, the room ends at the view's bottom. Its jump mode would then keep following from coming back, so it is
     * told the reader has the view again.
     */
    const giveBack = (log: HTMLElement) => {
      const below = vp.scrollHeight - vp.scrollTop - vp.clientHeight
      const id = question?.getAttribute('data-message-id')
      if (!pinned(vp) || below < 1 || !question || !id) return
      const offset = question.getBoundingClientRect().top - vp.getBoundingClientRect().top + vp.scrollTop
      const padStart = parseFloat(getComputedStyle(log).paddingTop) || 0
      scrollToMessage(id, { align: 'start', behavior: 'auto', scrollMargin: offset - padStart - vp.scrollTop })
      tell(vp, own)
    }
    // In an animation frame, asked for by a resize before Message Scroller asks for its own (its observers are made after
    // FollowGate's): the view may not show yet how Message Scroller follows the end or pins the question again after it.
    const check = () => {
      look = 0
      const moved = scrolled
      scrolled = false
      const now = newest()
      // A new question: Message Scroller pins it.
      if (now !== question) { question = now; theirs = false; pinnedAt = null }
      const log = spacerOf(vp)?.parentElement
      if (vp.hasAttribute('data-pending-scroll')) return
      // At rest at the very end, a move up at the view's same height, with no room held after it, is the reader's: Message
      // Scroller following the end only moves the view down, and lining a row up (a turn's fold held in place) holds room.
      // Nothing else tells an overlay scrollbar's drag apart (it's in the client box, and no wheel, touch or key comes with
      // it), and left following, the next row that grows takes the view back down.
      const wasEnd = endAt
      endAt = !holding.current && atEndOf(vp) ? { height: vp.clientHeight, top: vp.scrollTop } : null
      if (moved && !holding.current && wasEnd !== null && endAt === null && !pinned(vp) && wasEnd.height === vp.clientHeight && vp.scrollTop < wasEnd.top) {
        takeOver(false)
        return
      }
      if (!question || !log) return
      // Opened with its answer live: Message Scroller's default scroll pinned the question, not the reader.
      if (handOver) { handOver = false; takeOver(false); return }
      if (theirs) { giveBack(log); return }
      const was = pinnedAt
      pinnedAt = atPin(vp, question, log) ? vp.clientHeight : null
      // Only a move away from the pin, at the view's same height, is the reader's. Off it before (following the end, or
      // a question not pinned yet), the move is Message Scroller's own catching up with a resize; a view that changed
      // height (the composer grew or shrank) is clamped by the browser and pinned again by Message Scroller.
      if (!moved || pinnedAt !== null || was !== vp.clientHeight) return
      // Moved off the pin by something Message Scroller didn't hear: the next line of the answer would pin it back. At
      // rest at the very end, the reader is following the end instead.
      if (!holding.current && atEndOf(vp)) scrollToEnd()
      else takeOver(false)
    }
    const later = () => { if (!look) look = requestAnimationFrame(check) }
    // A wheel down while already at the very end moves nothing, so no scroll event comes to turn following back on: look
    // again once the frame has painted. A wheel up that has not moved the view yet is left off (it is the reader leaving); a sideways one (no deltaY) moves
    // nothing vertically, so it counts like a wheel down.
    const wheel = (e: Event) => {
      if (own.current) return
      takeOver(true)
      if (!(e instanceof WheelEvent) || e.deltaY < 0 || holding.current) return
      frame = requestAnimationFrame(() => { frame = 0; if (!holding.current && atEndOf(vp)) setFollow(true) })
    }
    const touch = () => takeOver(true)
    const onScroll = () => {
      if (!holding.current && atEndOf(vp)) setFollow(true)
      scrolled = true
      later()
    }
    // The scrollbar is outside the client box (a gutter); a press there drags the view.
    const pointer = (e: Event) => {
      resume()
      if (e.target !== vp || !(e instanceof MouseEvent)) return
      const box = vp.getBoundingClientRect()
      if (e.clientX >= box.left + vp.clientLeft + vp.clientWidth || e.clientY >= box.top + vp.clientTop + vp.clientHeight) takeOver(false)
    }
    // A scroll key with the focus on the page (the browser scrolls the last thread clicked) or in the thread.
    const key = (e: KeyboardEvent) => {
      const t = e.target
      if (!SCROLL_KEYS.has(e.key) || inField(t) || !(t === document.body || t === document.documentElement || (t instanceof Node && vp.contains(t)))) return
      takeOver(false)
    }
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later)
    resized?.observe(vp)
    const log = spacerOf(vp)?.parentElement
    if (log) resized?.observe(log)
    vp.addEventListener('wheel', wheel, { passive: true })
    vp.addEventListener('touchmove', touch, { passive: true })
    vp.addEventListener('scroll', onScroll, { passive: true })
    vp.addEventListener('keydown', resume)
    vp.addEventListener('pointerdown', pointer)
    document.addEventListener('keydown', key)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      if (look) cancelAnimationFrame(look)
      resized?.disconnect()
      vp.removeEventListener('wheel', wheel)
      vp.removeEventListener('touchmove', touch)
      vp.removeEventListener('scroll', onScroll)
      vp.removeEventListener('keydown', resume)
      vp.removeEventListener('pointerdown', pointer)
      document.removeEventListener('keydown', key)
    }
  }, [viewport, setFollow, scrollToEnd, scrollToMessage])
  return null
}
