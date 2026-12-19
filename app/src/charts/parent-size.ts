// The chart's width, from its container. Adapted from bklit-ui's chart-parent-size.tsx (MIT, see LICENSE-bklit-ui): the
// first measure happens in a layout effect, so the sized chart commits before the first paint (no blank frame while a
// ResizeObserver round-trips), and later changes come from the observer. Only the width: a chart's height is fixed, so
// the card around it never jumps.
import { type RefObject, useLayoutEffect, useState } from 'react'

/** Layout width of `element`, unaffected by CSS transforms (an opening window's zoom must not size the chart). */
function widthOf(element: HTMLElement): number {
  const width = Number.parseFloat(getComputedStyle(element).width)
  return Number.isFinite(width) ? width : element.clientWidth
}

export function useElementWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const apply = () => setWidth(Math.floor(widthOf(element)))
    apply()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(apply)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return width
}
