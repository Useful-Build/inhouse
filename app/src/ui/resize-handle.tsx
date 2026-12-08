// A separator that resizes the pane beside it (the sidebar, the chat's side panel): drag it, or focus it and use the
// arrow keys, Shift for a bigger step, Home and End for the narrowest and the widest. Its hit area straddles the pane's
// edge; a line shows on hover, while dragging and on keyboard focus. While a drag runs, <html> carries
// `data-resizing` (index.css): frames stop taking the pointer, so a page in the side panel can't swallow the moves, and
// the panes follow the pointer with no easing.
import { useEffect, useRef } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { cn } from '@/lib/utils'
import { clampWidth, keyWidth } from '../state/pane-width'

export function ResizeHandle({ label, controls, width, min, max, side, onResize, onDone, className }: {
  /** Its accessible name, "Resize sidebar" or "Resize panel". */
  label: string
  /** The id of the pane it resizes. */
  controls: string
  width: number
  min: number
  max: number
  /** Which side of the handle the pane is on: a pane on the left grows as the handle moves right. */
  side: 'left' | 'right'
  /** Each step of a drag or a key: the pane follows. */
  onResize: (width: number) => void
  /** The width it settled at (a drag's release, each key): the one to keep. */
  onDone: (width: number) => void
  className?: string
}) {
  const drag = useRef<{ x: number; from: number; at: number } | null>(null)
  const sign = side === 'left' ? 1 : -1
  // A handle that goes mid-drag (the panel closed under it) leaves the page taking the pointer again.
  useEffect(() => () => { if (drag.current !== null) delete document.documentElement.dataset.resizing }, [])
  const end = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (d === null) return
    drag.current = null
    delete document.documentElement.dataset.resizing
    delete e.currentTarget.dataset.dragging
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    onDone(d.at)
  }
  return (
    <div role="separator" aria-orientation="vertical" aria-label={label} aria-controls={controls}
      aria-valuenow={width} aria-valuemin={min} aria-valuemax={max} aria-valuetext={`${width} pixels`} tabIndex={0} data-resize-handle
      onPointerDown={e => {
        if (e.button !== 0) return
        // No text selection and no focus ring from a drag; the keyboard still focuses it.
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        e.currentTarget.dataset.dragging = ''
        document.documentElement.dataset.resizing = ''
        drag.current = { x: e.clientX, from: width, at: width }
      }}
      onPointerMove={e => {
        const d = drag.current
        if (d === null) return
        const next = clampWidth(d.from + sign * (e.clientX - d.x), min, max)
        if (next === d.at) return
        d.at = next
        onResize(next)
      }}
      onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
      onKeyDown={e => {
        const next = keyWidth(e.key, e.shiftKey, width, { min, max, grows: side === 'left' ? 'ArrowRight' : 'ArrowLeft' })
        if (next === null) return
        e.preventDefault()
        onResize(next)
        onDone(next)
      }}
      className={cn('group/resize relative -mx-1 w-2 flex-none cursor-col-resize touch-none outline-none', className)}>
      <i aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-transparent transition-colors duration-150 group-hover/resize:bg-brand group-focus-visible/resize:w-1 group-focus-visible/resize:bg-ring group-data-dragging/resize:bg-brand motion-reduce:transition-none" />
    </div>
  )
}
