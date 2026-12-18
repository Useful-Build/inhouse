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
 * near, it stays near.
 */
export function useNear(ref: RefObject<HTMLElement | null>, scrollerOf: (el: HTMLElement) => Element | null): boolean {
  const [near, setNear] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (near || !el) return
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) setNear(true) }, { root: scrollerOf(el), rootMargin: '100% 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [ref, near, scrollerOf])
  return near
}
