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

/** The ring's scale for the room available: 1 when the content fits, down to `min` when it doesn't. */
export function fitScale({ avail, natural, fixed, min = TODAY_SCALE_MIN }: FitScaleInput): FitScale {
  const scalable = natural - fixed
  if (!(scalable > 0)) return { scale: 1, scroll: avail < natural }
  if (avail >= natural) return { scale: 1, scroll: false }
  const atMin = fixed + scalable * min
  if (avail < atMin) return { scale: min, scroll: true }
  return { scale: (avail - fixed) / scalable, scroll: false }
}

/**
 * Fits the ring to `[data-today-middle]` with one ResizeObserver, writing `--today-scale` and the ring wrapper's natural
 * height (`--today-fit-height`) straight on the frame. The scale is rounded down to 0.005 at the source, and the
 * wrapper's negative margin reads the same variable, so a resize never re-renders React and never feeds back through
 * the observer (the middle's own box doesn't change with the margin).
 */
export function useTodayFit(shown: string, composing: boolean, gate: boolean) {
  const frame = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = frame.current
    const middle = el?.querySelector<HTMLElement>('[data-today-middle]')
    if (!el || !middle) return
    const measure = () => {
      const ring = middle.querySelector<HTMLElement>('[data-today-ring]')
      const inner = middle.firstElementChild instanceof HTMLElement ? middle.firstElementChild : null
      if (!inner) return
      const lift = middle.querySelector<HTMLElement>('[data-today-lift]')
      const switchEl = middle.querySelector<HTMLElement>('[data-today-switch]')
      const middleRect = middle.getBoundingClientRect()
      const innerRect = inner.getBoundingClientRect()
      // The lift's own translate moves its rects; subtracting it leaves the layout offsets used to cap the lift.
      const applied = lift ? translateY(lift) : 0
      const liftTop = lift ? lift.getBoundingClientRect().top - applied : innerRect.top
      const switchTop = switchEl ? switchEl.getBoundingClientRect().top - applied : liftTop
      const switchOffset = switchTop - innerRect.top
      const prev = lift?.previousElementSibling
      const floorOffset = prev instanceof HTMLElement ? Math.max(0, prev.getBoundingClientRect().bottom - innerRect.top) : 0

      const css = getComputedStyle(middle)
      const padTop = parseFloat(css.paddingTop)
      const padBottom = parseFloat(css.paddingBottom)
      if (!Number.isFinite(padTop) || !Number.isFinite(padBottom)) throw new Error('Today fit: the middle needs pixel padding.')
      // Fractional boxes here: rounding to whole pixels could make a scale just above a 0.005 step overflow.
      const avail = Math.min(middle.clientHeight, middleRect.height) - padTop - padBottom
      if (!(avail > 0)) return

      const clear = () => {
        el.style.removeProperty('--today-scale')
        el.style.removeProperty('--today-fit-height')
        el.style.removeProperty('--today-lift-room')
      }
      if (!ring) {
        el.style.removeProperty('--today-scale')
        el.style.removeProperty('--today-fit-height')
        if (!lift) { el.style.removeProperty('--today-lift-room'); return }
        if (!composing) { el.style.removeProperty('--today-lift-room'); return }
        const floor = Math.max(middleRect.top, prev instanceof HTMLElement ? prev.getBoundingClientRect().bottom : -Infinity)
        const allowed = Math.max(0, switchTop - floor)
        el.style.setProperty('--today-lift-room', `${-allowed}px`)
        return
      }
      // jsdom has no layout; in a browser the stage has its fixed height from the first layout.
      const scalable = ring.offsetHeight
      if (scalable <= 0) { clear(); return }
      // The wrapper's transform doesn't change inner's own box; its margin-bottom is the room the current scale frees.
      const margin = parseFloat(getComputedStyle(ring).marginBottom)
      if (!Number.isFinite(margin)) throw new Error('Today fit: the ring wrapper needs a pixel margin-bottom.')
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
      if (!Number.isFinite(rem)) throw new Error('Today fit: the root needs a pixel font size.')
      const hint = middle.querySelector<HTMLElement>('[data-ring-hint]')
      const hintNow = hint?.getBoundingClientRect().height ?? 0
      const hintSettled = hint ? (composing ? 0 : HINT_REM * rem) : 0
      const natural = innerRect.height - margin - hintNow + hintSettled
      // The open composer's lift is the approved 0.94 scale with its own margin; the fit scales the ring, and the
      // margin gives back the room the fit scale frees, so the two lifts compose without changing the approved margin.
      const liftScale = composing ? LIFT_SCALE : 1
      const fixed = natural - scalable + (composing ? -LIFT_MARGIN_REM * rem : 0)
      const min = TODAY_SCALE_MIN / liftScale
      const { scale: fit } = fitScale({ avail, natural: fixed + scalable, fixed, min })
      // With the switch pinned at the middle's top edge, the ring must also fit visually inside the middle. Its lift
      // can only move up by the room above the switch, so a fitted scale that would push the ring's bottom past the
      // composer stops at the visual bound instead.
      const ringOffset = ring.getBoundingClientRect().top - applied - innerRect.top
      const visualBase = ringOffset - switchOffset + floorOffset
      const visualScale = (middleRect.height - visualBase) / (scalable * liftScale)
      const bounded = Number.isFinite(visualScale) ? Math.max(min, Math.min(fit, visualScale)) : fit
      const rounded = Math.max(min, Math.min(1, Math.floor((bounded + 1e-9) / TODAY_SCALE_STEP) * TODAY_SCALE_STEP))
      const nextScale = String(rounded)
      const nextHeight = `${scalable}px`
      if (el.style.getPropertyValue('--today-fit-height') !== nextHeight) el.style.setProperty('--today-fit-height', nextHeight)
      if (el.style.getPropertyValue('--today-scale') !== nextScale) el.style.setProperty('--today-scale', nextScale)
      if (!lift) return
      if (!composing) { el.style.removeProperty('--today-lift-room'); return }
      const flow = fixed + scalable * rounded
      const autoTop = Math.max(0, (avail - flow) / 2)
      const floor = prev instanceof HTMLElement ? floorOffset : -Infinity
      const allowed = Math.max(0, prev instanceof HTMLElement ? switchOffset - floor : autoTop + switchOffset)
      el.style.setProperty('--today-lift-room', `${-allowed}px`)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(middle)
    return () => observer.disconnect()
  }, [shown, composing, gate])
  return frame
}

/** The y translation a lift wrapper currently carries; zero outside a compose or while it is off. */
function translateY(el: HTMLElement): number {
  const css = getComputedStyle(el).translate
  if (!css || css === 'none') return 0
  const y = parseFloat(css.split(/\s+/).at(-1) ?? '')
  return Number.isFinite(y) ? y : 0
}
