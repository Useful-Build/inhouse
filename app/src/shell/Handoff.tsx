// The startup logo: it draws itself on the loading screen (NotConnected.tsx), then moves to the sidebar as the app shows
// (App.tsx). Its own chunk (handoff-chunk.ts): the motion as numbers is handoff-motion.ts.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import { prefersReducedMotion } from '../screens/chat/reveal'
import { DOCK_MS, DRAW_MS, START_SIZE, dock, drawFrame } from './handoff-motion'
import { MARK } from './mark-shapes'

/**
 * The logo drawing itself, once, then still. With reduced motion it is the finished mark from the start, and `onDrawn` is
 * never called.
 */
export function DrawnMark({ onDrawn }: { onDrawn: () => void }) {
  const [t, setT] = useState(() => (prefersReducedMotion() ? DRAW_MS : 0))
  useEffect(() => {
    if (prefersReducedMotion()) return
    let start: number | undefined
    const step = (now: number) => {
      const at = Math.min(DRAW_MS, now - (start ??= now))
      setT(at)
      if (at < DRAW_MS) frame = requestAnimationFrame(step)
      else onDrawn()
    }
    let frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [onDrawn])
  return <MarkArt t={t} data-startup-mark={t < DRAW_MS ? 'drawing' : 'drawn'} className="pointer-events-none absolute inset-0" />
}

/** The logo `t` ms into its drawing, finished by default. */
function MarkArt({ t = DRAW_MS, ...svg }: { t?: number } & ComponentProps<'svg'>) {
  const id = 'mark' + useId().replace(/\W/g, '')
  const f = drawFrame(t)
  const drawing = t < DRAW_MS
  const { rx, ry, turn } = MARK.glint
  return (
    <svg viewBox="0 0 100 100" width={START_SIZE} height={START_SIZE} aria-hidden="true" {...svg}>
      {drawing && <>
        <clipPath id={`${id}-tile`}><rect width={100} height={100} rx={MARK.tileRadius} /></clipPath>
        <clipPath id={`${id}-blinds`}><rect x={0} y={MARK.sill - f.windows * (MARK.sill - MARK.windowTop)} width={64} height={f.windows * (MARK.sill - MARK.windowTop)} /></clipPath>
      </>}
      <g opacity={f.tile.opacity} transform={`translate(50 50) scale(${f.tile.scale}) translate(-50 -50)`}>
        <rect width={100} height={100} rx={MARK.tileRadius} className="fill-mark" />
        <g clipPath={drawing ? `url(#${id}-tile)` : undefined}>
          <g transform={`translate(0 ${f.house.drop})`}>
            <g transform={MARK.place}>
              <path d={MARK.house} className="fill-mark-house" />
              <path d={MARK.windows} clipPath={drawing ? `url(#${id}-blinds)` : undefined} className="fill-mark" />
              <g opacity={f.glint} className="fill-mark-house">
                {MARK.glints.map(({ cx, cy }) => <ellipse key={cx} cx={cx} cy={cy} rx={rx} ry={ry} transform={`rotate(${turn} ${cx} ${cy})`} />)}
              </g>
            </g>
          </g>
        </g>
      </g>
    </svg>
  )
}

/** The sidebar's mark as it shows now (expanded or the rail), or null: a phone's closed drawer has none. */
function landing(): { mark: HTMLElement; box: DOMRect } | null {
  const mark = document.querySelector<HTMLElement>('#sidebar [data-mark-landing]')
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
      <MarkArt />
    </div>
  )
}
