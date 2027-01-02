// The chart's size, from its container. Adapted from bklit-ui's chart-parent-size.tsx (MIT, see LICENSE-bklit-ui): the
// first measure happens in a layout effect, so the sized chart commits before the first paint (no blank frame while a
// ResizeObserver round-trips), and later changes come from the observer. Most charts read only the width: their
// height is fixed, so the card around them never jumps. The small form also fills its container's height.
import { type RefObject, useLayoutEffect, useState } from 'react'

type Side = 'width' | 'height'

/** Layout size of `element`, unaffected by CSS transforms (an opening window's zoom must not size the chart). */
function sizeOf(element: HTMLElement, side: Side): number {
  const size = Number.parseFloat(getComputedStyle(element)[side])
  return Number.isFinite(size) ? size : side === 'width' ? element.clientWidth : element.clientHeight
}

export const useElementWidth = (ref: RefObject<HTMLElement | null>): number => useElementSize(ref, 'width')

export function useElementSize(ref: RefObject<HTMLElement | null>, side: Side): number {
  const [size, setSize] = useState(0)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const apply = () => setSize(Math.floor(sizeOf(element, side)))
    apply()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(apply)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref, side])
  return size
}
