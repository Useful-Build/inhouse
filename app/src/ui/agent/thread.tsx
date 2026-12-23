// The thread's parts on ui-base's chat components (UI_BASE_V2 PR B): the scroll container on Message Scroller, the person's
// turn on Message + Bubble with our look, a long message folding on Bubble's collapsible, the markers, and Jump to latest.
// Message Scroller owns the scrolling: where a chat opens (its last question), pinning a new question near the top while the
// answer grows under it (D1), the reader's own scrolls (wheel, touch, keys) and keeping place when earlier messages load
// above. When it may follow the end is ours (FollowGate, U-02 option A): never while an answer is live or after it, until
// the reader is back at the end. So is handing the view to the reader, and the room under a question once they have it.
import { useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ComponentProps, MouseEvent, ReactNode, RefObject } from 'react'
import { cn } from '@/lib/utils'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Marker, MarkerContent } from '@/components/ui/marker'
import { Spinner } from '@/components/ui/spinner'
import { Message } from '@/components/ui/message'
import {
  MessageScroller, MessageScrollerContent, MessageScrollerItem, MessageScrollerProvider, MessageScrollerViewport,
  useMessageScroller, useMessageScrollerScrollable,
} from '@/components/ui/message-scroller'
import { Icon } from '../index'
import { FollowGate, PIN_PEEK_PX, atOpening } from './follow-end'
import { holdView } from './hold-view'
import { ViewChat, keepPlace, placeOf, useKeptOpen } from './view-memory'
import type { ViewPlace } from './view-memory'

/** The thread's rows in order (a question, a note or an answer turn each, or its stub): the log's children with a message id. */
function rowsOf(vp: HTMLElement): HTMLElement[] {
  const log = vp.querySelector('[role="log"]')
  if (!log) throw new Error('ThreadScroller: the thread has no log.')
  return [...log.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c.dataset.messageId !== undefined)
}

/**
 * The reader's place in the thread `vp` scrolls: the first row reaching past the line `line` px down the view (its top, for
 * the first row in it), or null at the end or where the chat opens.
 */
function placeIn(vp: HTMLElement, line = 0): ViewPlace | null {
  if (atOpening(vp)) return null
  const top = vp.getBoundingClientRect().top
  for (const el of rowsOf(vp)) {
    const r = el.getBoundingClientRect()
    if (r.bottom > top + line + 0.5) return { row: el.dataset.messageId!, offset: r.top - top }
  }
  return null
}

/**
 * Puts the view back on `place`'s row, at its offset, and hands the view to the reader (holdView), so Message Scroller
 * doesn't pin the newest question again and the end isn't followed. Nothing when the row isn't drawn: the chat opens as it opens.
 */
function putBack(vp: HTMLElement, place: ViewPlace): void {
  const row = rowsOf(vp).find(el => el.dataset.messageId === place.row)
  if (!row) return
  holdView(vp)
  vp.scrollTop += row.getBoundingClientRect().top - vp.getBoundingClientRect().top - place.offset
}

/**
 * The thread's scroll frame: a chat opens at its last question (or the end when the rest fits), and a new question settles
 * near the top with the answer growing under it (D1). While `hold` is on (an answer live, or its words still coming) the
 * view never follows the end (U-02, option A): the question stays where it settled, and the reader scrolls down or taps
 * Jump to latest. FollowGate keeps following off after that until the reader is back at the very end. Key it by chat:
 * each chat opens on its own, except that a chat the reader had scrolled away in comes back where they left it
 * (view-memory.ts, for the chat `ViewChat` names).
 */
export function ThreadScroller({ hold, viewport, className, children }: { hold: boolean; viewport: RefObject<HTMLDivElement | null>; className?: string; children: ReactNode }) {
  // Off from the start when the chat mounts with an answer live (a first send in a new chat, a chat opened mid-turn, a
  // remount): FollowGate sees no rise then, and following must not come back on when that answer ends.
  const [follow, setFollow] = useState(() => !hold)
  const chat = useContext(ViewChat)
  // After Message Scroller's own opening scroll (its log's layout effect, a child's, runs first) and before the first
  // paint: the reader's place is put back over it. Then each scroll notes the place, once a frame, and the last one is
  // noted as the chat goes (this cleanup runs while its rows are still on the page).
  // A thread that gets another width (the side panel opening by itself, a handle dragged) wraps again, and every row above
  // the reader's grows or shrinks: the row at the middle of the view, the one they are reading, is put back where it was.
  useLayoutEffect(() => {
    if (chat === null) return
    const vp = viewport.current
    if (!vp) throw new Error('ThreadScroller: the thread has no scroll box.')
    const left = placeOf(chat)
    if (left) putBack(vp, left)
    let frame = 0
    const reading = () => placeIn(vp, vp.clientHeight / 2)
    let width = vp.clientWidth, middle = reading()
    const note = () => { frame = 0; keepPlace(chat, placeIn(vp)); middle = reading() }
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      if (vp.clientWidth === width) return
      width = vp.clientWidth
      if (middle) putBack(vp, middle)
    })
    resized?.observe(vp)
    const scrolled = () => { if (!frame) frame = requestAnimationFrame(note) }
    vp.addEventListener('scroll', scrolled, { passive: true })
    return () => {
      vp.removeEventListener('scroll', scrolled)
      resized?.disconnect()
      if (frame) { cancelAnimationFrame(frame); note() }
    }
  }, [chat, viewport])
  return (
    <MessageScrollerProvider autoScroll={follow && !hold} defaultScrollPosition="last-anchor" scrollPreviousItemPeek={PIN_PEEK_PX}>
      <MessageScroller className={className}>
        {children}
        <FollowGate hold={hold} viewport={viewport} setFollow={setFollow} />
      </MessageScroller>
    </MessageScrollerProvider>
  )
}

/** The scrolling box. Its `overflow-auto` class is what the E2E helpers find from the log (`closest('.overflow-auto')`). */
export function ThreadViewport({ className, ...props }: ComponentProps<typeof MessageScrollerViewport>) {
  return <MessageScrollerViewport className={cn('overflow-auto', className)} {...props} />
}

/** The conversation as a log, so screen readers hear each new row once; `aria-busy` while an answer's words still come. */
export function ThreadLog({ className, ...props }: ComponentProps<typeof MessageScrollerContent>) {
  return <MessageScrollerContent role="log" aria-label="Conversation" className={cn('gap-0', className)} {...props} />
}

/**
 * Above the thread's first row while it has earlier pages. The next one is asked for by itself once this comes within a
 * view of the top (a reader scrolling up, or a thread that doesn't fill the view), so scrolling up reads on; the rows a
 * page adds above keep the reader's place (Message Scroller's prepend hold). It is one height whether it waits, reads or
 * offers a retry, so starting or failing a read moves nothing. A read that failed asks again only from its button, never
 * by itself in a loop, and says so (an alert: the read may have started with no press). Pressed from the keyboard, the
 * button gives the focus to the thread as it goes, and takes it back if the read fails again and the reader
 * hasn't moved it. Nothing is asked for before Message Scroller has opened the chat at its end (`data-pending-scroll`).
 */
export function EarlierPages({ viewport, state, onMore }: { viewport: RefObject<HTMLDivElement | null>; state: 'ready' | 'loading' | 'error'; onMore: () => void }) {
  const mark = useRef<HTMLDivElement>(null)
  const retry = useRef<HTMLButtonElement>(null)
  const more = useRef<HTMLButtonElement>(null)
  /** The reader is on these controls from the keyboard: the focus follows them when one goes and the other comes. */
  const byKeys = useRef(false)
  /** "Show earlier messages" has the focus: it says the read is out in place of the spinner. */
  const [onMoreButton, setOnMoreButton] = useState(false)
  const ask = useEffectEvent(onMore)
  useEffect(() => {
    // Only from where the press left it: a reader who has moved on (to the composer, say) keeps their focus, or their next
    // Space or Enter would press the button by accident.
    const at = document.activeElement
    const left = at === viewport.current || at === document.body
    if (state === 'error' && byKeys.current && left) retry.current?.focus({ preventScroll: true })
    if (state === 'ready') {
      // A keyboard retry that worked: back to the control that loads the next page.
      if (byKeys.current && left) more.current?.focus({ preventScroll: true })
      byKeys.current = false
    }
  }, [state, viewport])
  useEffect(() => {
    const el = mark.current
    const view = viewport.current
    if (state !== 'ready' || !el || !view) return
    const near = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting) && !view.hasAttribute('data-pending-scroll')) ask()
    }, { root: view, rootMargin: '100% 0px 0px 0px' })
    near.observe(el)
    // Once the chat is placed, a thread that still shows this (it doesn't fill the view) asks: observing again is told the
    // mark's place at once.
    const placed = new MutationObserver(() => {
      if (view.hasAttribute('data-pending-scroll')) return
      near.unobserve(el)
      near.observe(el)
    })
    placed.observe(view, { attributes: true, attributeFilter: ['data-pending-scroll'] })
    return () => { near.disconnect(); placed.disconnect() }
  }, [state, viewport])
  return (
    <div ref={mark} data-earlier-pages className="mt-2 flex h-8 items-center justify-center">
      {state === 'error'
        ? (
            <div role="alert">
              <Button ref={retry} variant="soft" size="sm" onClick={(e: MouseEvent<HTMLButtonElement>) => {
                // From a keyboard (`detail` 0): the button goes as the read starts, so the focus moves to the thread first.
                byKeys.current = e.detail === 0 && document.activeElement === e.currentTarget
                if (byKeys.current) viewport.current?.focus({ preventScroll: true })
                onMore()
              }}>Couldn't load earlier messages. Try again</Button>
            </div>
          )
        : (
            <>
              {/* The pages load as the reader nears the top; a reader who doesn't scroll (a screen reader, the keyboard)
                  gets this. Hidden until it has the focus, and it stays through the read so the focus isn't dropped. */}
              <Button ref={more} variant="soft" size="sm" data-earlier-more aria-disabled={state === 'loading' || undefined}
                className="not-focus:sr-only"
                onFocus={() => { byKeys.current = true; setOnMoreButton(true) }} onBlur={e => { setOnMoreButton(false); if (e.relatedTarget !== null) byKeys.current = false }}
                onClick={() => { if (state === 'ready') onMore() }}>
                {state === 'loading' ? 'Loading earlier messages' : 'Show earlier messages'}
              </Button>
              {state === 'loading' && !onMoreButton && <Spinner label="Loading earlier messages" className="text-foreground-3" />}
            </>
          )}
    </div>
  )
}

/**
 * One block of the thread (a question, a note, an answer turn). `anchor` marks the person's newest question: it is the turn
 * a new ask pins near the top. Only the newest one is an anchor, so a row redrawn under a new key (a sent question taking
 * its stored id) can't send the view back to an older question. `data-thread-row` paints the row in full (index.css).
 */
export function ThreadRow({ id, anchor = false, ...props }: Omit<ComponentProps<typeof MessageScrollerItem>, 'messageId' | 'scrollAnchor'> & { id: string; anchor?: boolean }) {
  return <MessageScrollerItem data-thread-row messageId={id} scrollAnchor={anchor} {...props} />
}

/**
 * A row far from the view, as an empty box of the height it had (row-window.ts): a row of its own id, so it keeps its place
 * in the log and in Message Scroller's rows; `mt` is the row's own margin class. Quiet (`aria-live="off"`), like every row
 * of a long thread but the newest: the row that replaces it when it comes back is not read out as news.
 */
export function ThreadStub({ id, height, mt }: { id: string; height: number | undefined; mt: string }) {
  return <ThreadRow id={id} data-chat-msg data-stub aria-live="off" style={{ height }} className={`relative ${mt}`} />
}

/**
 * Centred above the composer while there is more below: to the end. At rest the view then follows the end (FollowGate);
 * while an answer is live it goes there once, and the answer grows on below.
 * The button goes once the view is at the end, so when a keyboard pressed it, focus moves to `focusAfter` (the composer)
 * instead of dropping to the page.
 */
export function JumpToLatest({ focusAfter }: { focusAfter: () => HTMLElement | null }) {
  const { end } = useMessageScrollerScrollable()
  const { scrollToEnd } = useMessageScroller()
  if (!end) return null
  const jump = (e: MouseEvent<HTMLButtonElement>) => {
    // From a keyboard only (`detail` 0): a tap must not open a phone's keyboard.
    if (e.detail === 0 && document.activeElement === e.currentTarget) focusAfter()?.focus({ preventScroll: true })
    scrollToEnd()
  }
  return (
    // Clear of an answer's sources at the left and your messages at the right (M12).
    <div className="absolute bottom-2 left-1/2 -translate-x-1/2">
      <Button type="button" variant="outline" size="icon-round" aria-label="Jump to latest" onClick={jump}>
        <Icon name="arrow_downward" size={18} />
      </Button>
    </div>
  )
}

/**
 * The person's own message: Message at the end, a Bubble in our look (the soft `bubble` fill, round, the reading size).
 * `max` caps its width (a share of the column); `actions` sit beside the bubble; `selected` while it is being edited.
 */
export function UserTurn({ max, selected, actions, children }: { max: string; selected?: boolean; actions?: ReactNode; children: ReactNode }) {
  return (
    <Message align="end">
      <Bubble align="end" className={cn('relative items-end gap-0 *:data-[slot=bubble-content]:bg-bubble', max)}>
        <BubbleContent className={cn('max-w-bubble-measure rounded-3xl border-0 px-4.5 py-3 text-md leading-prose text-pretty whitespace-pre-wrap wrap-anywhere', selected && 'shadow-selected')}>
          {children}
        </BubbleContent>
        {actions}
      </Bubble>
    </Message>
  )
}

/**
 * A long message shows about eight lines, with Show more (M8) on Bubble's collapsible. `onToggle` keeps the reader's place.
 * `keep` names it in its chat: shown in full when the reader left it so (view-memory.ts).
 */
export function LongText({ text, keep, onToggle }: { text: string; keep: string; onToggle: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const id = useId()
  const kept = useKeptOpen(keep)
  const [open, setOpen] = useState(kept.was)
  const [long, setLong] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || open) return
    const check = () => setLong(el.scrollHeight > el.clientHeight + 1)
    check()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [open, text])
  return (
    <Collapsible open={open} onOpenChange={o => { onToggle(); setOpen(o); kept.keep(o) }}>
      <div ref={ref} id={id} data-long-text className={cn(!open && 'line-clamp-8')}>{text}</div>
      {(long || open) && (
        <CollapsibleTrigger asChild>
          {/* Its visible words are its name (label in name); aria-expanded carries the state. The text is always there
              (clamped while closed), so the trigger controls it, not a CollapsibleContent. */}
          <button type="button" aria-controls={id}
            className="-ml-1 mt-1.5 flex h-7 items-center gap-0.5 rounded-md pr-1.5 pl-1 text-sm font-medium text-foreground-3 hover:bg-fill-strong hover:text-foreground">
            {open ? 'Show less' : 'Show more'}<Icon name={open ? 'expand_less' : 'expand_more'} size={17} />
          </button>
        </CollapsibleTrigger>
      )}
    </Collapsible>
  )
}

/** A line across the thread with a centred label: a time ("Today 8:03 AM") or a model switch ("Switched to Fast"). */
export function ThreadMarker({ kind, children }: { kind: 'time' | 'model'; children: ReactNode }) {
  return (
    <Marker variant="separator" data-thread-marker={kind} className="mb-3.5">
      <MarkerContent>{children}</MarkerContent>
    </Marker>
  )
}

/** A note in the thread (a stopped answer, a file left out), centred, with an optional action (Retry). */
export function NoteMarker({ children }: { children: ReactNode }) {
  return (
    <Marker className="flex-wrap justify-center gap-x-2 gap-y-1 px-2 py-0.5 text-center">{children}</Marker>
  )
}
