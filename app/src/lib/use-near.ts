// Whether an element has come near the part of the page a person is looking at: what a card waits for before it loads
// something heavy (a preview drawn from the file, a video's first bytes).
import { useEffect, useState } from 'react'
import type { RefObject } from 'react'

/** The nearest box around `el` that scrolls up and down, or null when the window does. */
export function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p)
    if (overflowY === 'auto' || overflowY === 'scroll') return p
  }
  return null
}

/**
 * Whether `ref` has come within a screen's height of its scroller: `scrollerOf` finds it (null is the window). Once
 * near, it stays near, unless it's to `follow`: then it's near only while it is.
 */
export function useNear(ref: RefObject<HTMLElement | null>, scrollerOf: (el: HTMLElement) => Element | null, follow = false): boolean {
  const [near, setNear] = useState(false)
  const settled = near && !follow
  useEffect(() => {
    const el = ref.current
    if (settled || !el) return
    const io = new IntersectionObserver(es => { if (follow) setNear(es[es.length - 1].isIntersecting); else if (es[0].isIntersecting) setNear(true) }, { root: scrollerOf(el), rootMargin: '100% 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [ref, settled, follow, scrollerOf])
  return near
}
