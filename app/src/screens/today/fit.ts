// Today's ring fit: how much the ring scales to fit the room between the header and the composer. The maths is pure;
// the hook measures the laid-out middle once on mount and on every resize, and writes the scale on the frame's style.
import { useLayoutEffect, useRef } from 'react'

/** The readable floor for a card's 13.5px rows. Below it the ring stops shrinking and the middle scrolls. */
export const TODAY_SCALE_MIN = 0.76
/** The scale written to CSS, rounded down to this step so rounding can never overflow the row. */
export const TODAY_SCALE_STEP = 0.005

// Mirrors the open composer's lift and the hint's set height in index.css, so fitting ignores their transitions.
const LIFT_SCALE = 0.94
const LIFT_MARGIN_REM = 2.125
const HINT_REM = 2
/** The open ring's lift (`.today-lift-ring` in index.css, held equal by fit.property.test.ts): the most of an overhang
 *  the lift itself hides. */
export const LIFT_ROOM = 14
/** A question the app wrote into the composer wraps to this many lines at most; more is a long draft. */
const DRAFT_LINES = 3

export interface FitScaleInput {
  /** The middle's content height (its client height less padding). */
  avail: number
  /** The middle's laid-out height at scale 1. */
  natural: number
  /** The part of `natural` that doesn't scale: the switch, a list gate and the hint line. */
  fixed: number
  min?: number
}

export interface FitScale {
  /** Between `min` and 1. */
  scale: number
  /** True when even `min` doesn't fit, so the middle scrolls. */
  scroll: boolean
}

/** The middle's height when its siblings are at their settled sizes: the frame less the header and the dock's padding
 *  and composer target height. During the composer's height transition the middle's live height is mid-morph; this
 *  settles the fit on the layout the open or close is heading to, so its scale never chases intermediate sizes. */
export function settledAvail(frameH: number, headerH: number, dockPadTop: number, dockPadBottom: number, composerH: number): number {
  return frameH - headerH - dockPadTop - dockPadBottom - composerH
}

/** The ring's scale for the room available: 1 when the content fits, down to `min` when it doesn't. */
export function fitScale({ avail, natural, fixed, min = TODAY_SCALE_MIN }: FitScaleInput): FitScale {
  const scalable = natural - fixed
  if (!(scalable > 0)) return { scale: 1, scroll: avail < natural }
  if (avail >= natural) return { scale: 1, scroll: false }
  const atMin = fixed + scalable * min
  if (avail < atMin) return { scale: min, scroll: true }
  return { scale: (avail - fixed) / scalable, scroll: false }
}

export interface OpenFit {
  /** The px the open ring's negative margin gives back. */
  room: number
  /** True when the settled layout still overflows, so the middle is kept at its end to show the front card's actions. */
  pin: boolean
}

/**
 * The open ring at its floor: the margin gives back the overhang `laid - avail`, at most `cap` (the lift's own room,
 * which carries the ring up by as much). A taller overhang, as a long draft grows the composer, stays in the middle's
 * scroll height and pins the middle to its end, so the front card's actions stay above the composer. Decided from the
 * settled layout, not the live scroll height, so a plain open's transition never jumps the ring.
 */
export function openFit(laid: number, avail: number, composing: boolean, cap = LIFT_ROOM): OpenFit {
  if (!composing) return { room: 0, pin: false }
  const room = Math.min(Math.max(laid - avail, 0), cap)
  return { room, pin: laid - room - avail > 0.5 }
}

/**
 * Fits the ring to `[data-today-middle]` with one ResizeObserver, writing `--today-scale`, the ring wrapper's natural
 * height (`--today-fit-height`) and, at its floor, the room its margin gives back (`--today-fit-room`) straight on the
 * frame. The scale is rounded down to 0.005 at the source, and the wrapper's negative margin reads the same variables,
 * so a resize never re-renders React and never feeds back through the observer (the middle's own box doesn't change with
 * the margin). While composing, a middle whose settled layout overflows is kept scrolled to its end, so the front card's
 * actions stay above a composer a long draft has grown, and goes back to the top when composing ends. Lists and scenes don't scale: the hook also caps their composer lift to the room above the switch, so
 * their panel can scroll while the switch stays visible.
 */
export function useTodayFit(shown: string, composing: boolean, gate: boolean) {
  const frame = useRef<HTMLDivElement>(null)
  // Whether the fit moved the middle's scroll while composing, so it goes back to the top once composing ends.
  const pinned = useRef(false)
  useLayoutEffect(() => {
    const el = frame.current
    const middle = el?.querySelector<HTMLElement>('[data-today-middle]')
    if (!el || !middle) return
    // Whether the last fit keeps the middle at its end.
    let holdsEnd = false
    const toEnd = () => { middle.scrollTop = middle.scrollHeight - middle.clientHeight }
    const measure = () => {
      if (!composing && pinned.current) {
        pinned.current = false
        middle.scrollTop = 0
      }
      // Before the header is measured: it opens out again once the composer has closed.
      if (!composing) el.removeAttribute('data-today-fold')
      const ring = middle.querySelector<HTMLElement>('[data-today-ring]')
      const inner = middle.firstElementChild instanceof HTMLElement ? middle.firstElementChild : null
      if (!inner) return
      const css = getComputedStyle(middle)
      const padTop = parseFloat(css.paddingTop)
      const padBottom = parseFloat(css.paddingBottom)
      if (!Number.isFinite(padTop) || !Number.isFinite(padBottom)) throw new Error('Today fit: the middle needs pixel padding.')
      const middleRect = middle.getBoundingClientRect()
      // Fractional boxes here: rounding to whole pixels could make a scale just above a 0.005 step overflow.
      const live = Math.min(middle.clientHeight, middleRect.height) - padTop - padBottom
      const header = el.querySelector<HTMLElement>('[data-today-header]')
      const dock = el.querySelector<HTMLElement>(':scope > [data-bottom-dock]')
      const composer = dock?.querySelector<HTMLElement>('[data-composer]')
      const composerH = composer?.style.height ? Number.parseFloat(composer.style.height) : Number.NaN
      const dockCss = dock ? getComputedStyle(dock) : null
      const dockPadTop = dockCss ? Number.parseFloat(dockCss.paddingTop) : Number.NaN
      const dockPadBottom = dockCss ? Number.parseFloat(dockCss.paddingBottom) : Number.NaN
      const settled = header && Number.isFinite(composerH) && Number.isFinite(dockPadTop) && Number.isFinite(dockPadBottom)
        ? settledAvail(el.getBoundingClientRect().height, header.getBoundingClientRect().height, dockPadTop, dockPadBottom, composerH) - padTop - padBottom
        : live
      const avail = settled > 0 ? settled : live
      if (!(avail > 0)) return

      const liftRoom = (): number | null => {
        const lift = middle.querySelector<HTMLElement>('[data-today-lift]')
        const switchEl = middle.querySelector<HTMLElement>('[data-today-switch]')
        if (!lift || !composing) { el.style.removeProperty('--today-lift-room'); return null }
        const applied = translateY(lift)
        const switchTop = switchEl ? switchEl.getBoundingClientRect().top - applied : lift.getBoundingClientRect().top - applied
        const prev = lift.previousElementSibling
        const floor = Math.max(middleRect.top, prev instanceof HTMLElement ? prev.getBoundingClientRect().bottom : -Infinity)
        const allowed = Math.max(0, switchTop - floor)
        el.style.setProperty('--today-lift-room', `${-allowed}px`)
        return allowed
      }

      if (!ring) {
        el.style.removeProperty('--today-scale')
        el.style.removeProperty('--today-fit-height')
        el.style.removeProperty('--today-fit-room')
        liftRoom()
        return
      }

      // jsdom has no layout; in a browser the stage has its fixed height from the first layout.
      const scalable = ring.offsetHeight
      if (scalable <= 0) {
        el.style.removeProperty('--today-scale')
        el.style.removeProperty('--today-fit-height')
        el.style.removeProperty('--today-fit-room')
        el.style.removeProperty('--today-lift-room')
        return
      }
      // The wrapper's transform doesn't change inner's own box; its margin-bottom is the room the current scale frees.
      const margin = parseFloat(getComputedStyle(ring).marginBottom)
      if (!Number.isFinite(margin)) throw new Error('Today fit: the ring wrapper needs a pixel margin-bottom.')
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
      if (!Number.isFinite(rem)) throw new Error('Today fit: the root needs a pixel font size.')
      const innerRect = inner.getBoundingClientRect()
      const hint = middle.querySelector<HTMLElement>('[data-ring-hint]')
      const hintNow = hint?.getBoundingClientRect().height ?? 0
      const hintSettled = hint ? (composing ? 0 : HINT_REM * rem) : 0
      const natural = innerRect.height - margin - hintNow + hintSettled
      // The open composer's lift is the approved 0.94 scale with its own margin; the fit scales the ring, and the
      // margin gives back the room the fit scale frees, so the two lifts compose without changing the approved margin.
      const liftScale = composing ? LIFT_SCALE : 1
      const fixed = natural - scalable + (composing ? -LIFT_MARGIN_REM * rem : 0)
      const min = TODAY_SCALE_MIN / liftScale
      const { scale } = fitScale({ avail, natural: fixed + scalable, fixed, min })
      const rounded = Math.max(min, Math.min(1, Math.floor((scale + 1e-9) / TODAY_SCALE_STEP) * TODAY_SCALE_STEP))
      const nextScale = String(rounded)
      const nextHeight = `${scalable}px`
      if (el.style.getPropertyValue('--today-fit-height') !== nextHeight) el.style.setProperty('--today-fit-height', nextHeight)
      if (el.style.getPropertyValue('--today-scale') !== nextScale) el.style.setProperty('--today-scale', nextScale)
      // Cap the ring's lift to the room above the switch too, and never give back more margin than the lift carries up.
      const allowed = liftRoom()
      const cap = allowed === null ? LIFT_ROOM : Math.min(LIFT_ROOM, allowed)
      // At the floor the open ring can still be a few pixels taller than the room; the negative margin absorbs up to
      // the lift's own room, so nothing scrolls under the dock for those, and a taller overhang scrolls the middle.
      const { room, pin } = openFit(fixed + scalable * rounded, avail, composing, cap)
      // No room even at the floor: the header gives some up (index.css) before anything scrolls the switch away, first
      // its greeting and figures, then its notices. It stays folded until the composer closes, so it can't flap.
      const fold = Number(el.getAttribute('data-today-fold') ?? 0)
      // A long draft is the person's own to scroll past, and keeps the header.
      if (pin && fold < 2 && !longDraft(composer)) {
        el.setAttribute('data-today-fold', String(fold + 1))
        measure()
        return
      }
      const nextRoom = room > 0 ? `${-room}px` : ''
      if (el.style.getPropertyValue('--today-fit-room') !== nextRoom) {
        if (nextRoom) el.style.setProperty('--today-fit-room', nextRoom)
        else el.style.removeProperty('--today-fit-room')
      }
      // A long draft can grow the composer past what even the floor needs: keep the front card's actions in view above
      // it. Only a resize or the end of the fit's own motion does this, so a scroll back up while composing stays until
      // the next line grows the box.
      holdsEnd = pin
      if (pin) {
        pinned.current = true
        toEnd()
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(middle)
    // The lift's translate and the ring's margin can still be moving the content's end after the box's last resize,
    // and neither resizes the box, so a pin taken mid-way would stop short of the end. Only the scroll moves here:
    // fitting again would nudge the lift and start the motion over, without end.
    const settledMotion = (e: Event) => {
      if (holdsEnd && e.target instanceof Element && e.target.matches('[data-today-lift], [data-today-ring]')) toEnd()
    }
    middle.addEventListener('transitionend', settledMotion)
    return () => {
      observer.disconnect()
      middle.removeEventListener('transitionend', settledMotion)
    }
  }, [shown, composing, gate])
  return frame
}

/** Whether the draft has grown the composer's field past `DRAFT_LINES`. */
function longDraft(composer: HTMLElement | null | undefined): boolean {
  const field = composer?.querySelector('textarea')
  if (!field) return false
  const line = parseFloat(getComputedStyle(field).lineHeight)
  if (!Number.isFinite(line)) throw new Error('Today fit: the composer field needs a pixel line height.')
  // The content's height, not the box's: the box is still growing to it when the overflow is first measured.
  return Math.round(field.scrollHeight / line) > DRAFT_LINES
}

/** The y translation a lift wrapper currently carries; zero outside a compose or while it is off. */
function translateY(el: HTMLElement): number {
  const css = getComputedStyle(el).translate
  if (!css || css === 'none') return 0
  const y = parseFloat(css.split(/\s+/).at(-1) ?? '')
  return Number.isFinite(y) ? y : 0
}
