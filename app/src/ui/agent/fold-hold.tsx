// Keeps the answer card still when its turn ends (U-02, chat bubbles option B). At turn end the notes above the last text part
// fold into the steps row and the row itself appears, so what sits above the card changes height in one commit. Before that
// commit paints, this moves the view by exactly that change, so the card's top stays where the reader saw it; the rows above
// it slide into place instead (skipped for reduced motion). Near the top of a new chat the view can't scroll far enough: the
// card then slides from where it was to its new place, the same way (no room is added above the first question). Message
// Scroller owns the scrolling: the move goes through its own `scrollToMessage`, which makes room below when needed and stops
// it pinning the question back to the top. That room is the reader's to have back (FollowGate gives it back as the view
// leaves it or the thread fills it): Message Scroller would keep it until the next question.
import { Component } from 'react'
import type { RefObject } from 'react'
import { useMessageScroller } from '@/components/ui/message-scroller'
import { holdView } from './hold-view'

const SLIDE_MS = 280
const SLIDE_EASE = 'cubic-bezier(0.2, 0, 0, 1)'

/** The newest turn's answer card: `cardId` its element's `data-part-id`, `rowId` its thread row, `ended` once the turn is over. */
export interface FoldTarget { rowId: string; cardId: string; ended: boolean }

type ScrollToMessage = ReturnType<typeof useMessageScroller>['scrollToMessage']
interface HoldProps { target: FoldTarget | null; viewport: RefObject<HTMLDivElement | null>; scrollToMessage: ScrollToMessage }
/** Read in the fold's own commit, before its DOM changes: where the reader sees the card, and where the view is scrolled. */
interface Seen { was: number; before: number }

const reduced = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
const cardOf = (vp: HTMLElement, id: string) => vp.querySelector<HTMLElement>(`[data-part-id="${CSS.escape(id)}"]`)

/**
 * A class for its one hook React has no function form of: `getSnapshotBeforeUpdate` reads the page as it was painted, in the
 * same commit as the fold. Values kept from an earlier commit or scroll event go stale in between (Message Scroller keeps the
 * question in place in an animation frame, the reader scrolls), and the card would jump by the difference.
 */
class Hold extends Component<HoldProps> {
  getSnapshotBeforeUpdate(prev: HoldProps): Seen | null {
    const t = this.props.target, p = prev.target
    if (!t || !p || p.cardId !== t.cardId || p.ended || !t.ended) return null
    const vp = this.props.viewport.current
    const card = vp ? cardOf(vp, t.cardId) : null
    if (!vp || !card) return null
    return { was: card.getBoundingClientRect().top - vp.getBoundingClientRect().top, before: vp.scrollTop }
  }

  componentDidUpdate(_prev: HoldProps, _state: unknown, seen: Seen | null) {
    const { target, viewport, scrollToMessage } = this.props
    const vp = viewport.current
    const card = seen && target && vp ? cardOf(vp, target.cardId) : null
    if (!seen || !target || !vp || !card) return
    const { was, before } = seen
    const offsetOf = (el: HTMLElement) => el.getBoundingClientRect().top - vp.getBoundingClientRect().top + vp.scrollTop
    // How far the card moved in the content (the notes folded, the steps row came).
    const delta = offsetOf(card) - (was + before)
    if (Math.abs(delta) < 0.5) return
    // Below the view it is not what the reader is looking at: leave the view alone.
    if (was > vp.clientHeight) return
    const row = vp.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(target.rowId)}"]`)
    const log = row?.parentElement
    if (!row || !log) return
    // The view can't scroll above the top: there the card moves instead (it slides, below).
    const want = Math.max(0, before + delta)
    // Message Scroller lines the row up `scrollMargin` below the content's padding: pick the margin that lands on `want`.
    const padStart = parseFloat(getComputedStyle(log).paddingTop) || 0
    scrollToMessage(target.rowId, { align: 'start', behavior: 'auto', scrollMargin: offsetOf(row) - padStart - want })
    holdView(vp)
    if (reduced()) return
    // How far each moved on screen: the card by `cardShift` (none when held), the rows above the turn by `scrolled`, and
    // what sits above the card in its own row by `cardShift - delta`. Each slides in from where it was, the steps row fading in.
    const cardShift = offsetOf(card) - vp.scrollTop - was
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
  }

  render() { return null }
}

/** Rendered inside ThreadScroller, after the thread: it updates with every commit of the thread and acts on the one where `target` ends. */
export function FoldHold({ target, viewport }: { target: FoldTarget | null; viewport: RefObject<HTMLDivElement | null> }) {
  const { scrollToMessage } = useMessageScroller()
  return <Hold target={target} viewport={viewport} scrollToMessage={scrollToMessage} />
}
