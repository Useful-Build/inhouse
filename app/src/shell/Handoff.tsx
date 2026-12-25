// The startup logo: it draws itself on the loading screen (NotConnected.tsx), then moves to the sidebar as the app shows
// (App.tsx). Its own chunk (handoff-chunk.ts): the motion as numbers is handoff-motion.ts.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { prefersReducedMotion } from '../screens/chat/reveal'
import { InhouseMark } from '../ui'
import { RELAY } from '../ui/relay'
import { DOCK_MS, DRAW_MS, OPTICAL_SHIFT, START_SIZE, dock, drawFrame } from './handoff-motion'

/**
 * The logo drawing itself, once, then still. With reduced motion it is the finished mark from the start, and `onDrawn` is
 * never called. The svg is twice the logo's size, so the dot's arc has room outside the 32-unit artboard.
 */
export function DrawnMark({ onDrawn }: { onDrawn: () => void }) {
  const clip = 'relay' + useId().replace(/\W/g, '')
  const [t, setT] = useState(() => (prefersReducedMotion() ? DRAW_MS : 0))
  useEffect(() => {
    if (prefersReducedMotion()) return
    let start: number | undefined
    const step = (now: number) => {
      const at = Math.min(DRAW_MS, now - (start ??= now))
      setT(at)
      if (at < DRAW_MS) id = requestAnimationFrame(step)
      else onDrawn()
    }
    let id = requestAnimationFrame(step)
    return () => cancelAnimationFrame(id)
  }, [onDrawn])
  const f = drawFrame(t)
  const drawing = t < DRAW_MS
  return (
    <svg viewBox="-16 -16 64 64" width={START_SIZE * 2} height={START_SIZE * 2} aria-hidden="true" data-startup-mark={drawing ? 'drawing' : 'drawn'}
      style={{ transform: `translateX(${OPTICAL_SHIFT}px)` }} className="pointer-events-none absolute -inset-11 max-w-none fill-current text-foreground">
      {drawing && <clipPath id={clip}><polygon points={`-50,${f.cut - 50} 50,${f.cut + 50} 50,110 -50,110`} /></clipPath>}
      <path d={RELAY.arm} clipPath={drawing ? `url(#${clip})` : undefined} />
      <path d={RELAY.foot} transform={`translate(0 ${f.foot.drop})`} opacity={f.foot.opacity} />
      {drawing && <g className="fill-brand">{f.trail.map((d, i) => <circle key={i} cx={d.x} cy={d.y} r={d.r} opacity={d.opacity} />)}</g>}
      {drawing && <circle cx={6} cy={6} r={f.ring.r} opacity={f.ring.opacity} strokeWidth={.34} className="fill-none stroke-brand" />}
      <circle cx={f.dot.x} cy={f.dot.y} r={f.dot.r} />
      {drawing && <circle cx={f.dot.x} cy={f.dot.y} r={f.dot.r} opacity={f.signal} className="fill-brand" />}
    </svg>
  )
}

/** The sidebar's mark as it shows now (expanded or the rail), or null: a phone's closed drawer has none. */
function landing(): { mark: SVGElement; box: DOMRect } | null {
  const mark = document.querySelector<SVGElement>('#sidebar [data-mark-landing]')
  const box = mark?.getBoundingClientRect()
  return mark && box && box.width > 0 && box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight ? { mark, box } : null
}

/**
 * The startup logo on its way from the loading screen's middle to the sidebar's mark, over a shell that already works.
 * App mounts it with the shell, once, only when the logo had finished drawing itself. It never shows, or goes
 * early, when there is nowhere to land, with reduced motion, or once the mark or the window has moved. The sidebar's own
 * mark keeps its place and is hidden only meanwhile: the effect's cleanup shows it again, whichever way this ends.
 */
export function MarkFlight() {
  const [over, setOver] = useState(false)
  const logo = useRef<HTMLDivElement>(null)
  // A layout effect: the shell's first painted frame already has the logo where the loading screen had it.
  useLayoutEffect(() => {
    const el = logo.current
    if (!el) return
    const to = prefersReducedMotion() ? null : landing()
    if (!to) { setOver(true); return }
    const view = { width: innerWidth, height: innerHeight }
    const place = (elapsed: number) => {
      const { x, y, size } = dock(elapsed, view, to.box)
      el.style.transform = `translate(${x - START_SIZE / 2}px, ${y - START_SIZE / 2}px) scale(${size / START_SIZE})`
    }
    /** Read every frame, so any cause counts: a resize, the sidebar collapsing, its column scrolling, a page change. */
    const moved = () => {
      const now = landing()
      return now?.mark !== to.mark || now.box.left !== to.box.left || now.box.top !== to.box.top || now.box.width !== to.box.width
        || innerWidth !== view.width || innerHeight !== view.height
    }
    let start: number | undefined
    const step = (now: number) => {
      const elapsed = now - (start ??= now)
      if (elapsed >= DOCK_MS || moved()) { setOver(true); return }
      place(elapsed)
      id = requestAnimationFrame(step)
    }
    to.mark.style.visibility = 'hidden'
    place(0)
    let id = requestAnimationFrame(step)
    return () => { cancelAnimationFrame(id); to.mark.style.visibility = '' }
  }, [over])
  if (over) return null
  return (
    <div ref={logo} aria-hidden="true" data-mark-flight className="pointer-events-none fixed top-0 left-0">
      <InhouseMark size={START_SIZE} />
    </div>
  )
}
