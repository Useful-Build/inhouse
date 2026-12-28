// Moving through a chart's points from the keyboard, and saying where that landed.
import type { KeyboardEvent } from 'react'

/**
 * Where Left, Right, Home or End go from point `from` of `n`, stopping at the ends; null for any other key, which stays
 * the browser's (so do these with a modifier held: Alt+Left is Back).
 */
export function keyedIndex(e: KeyboardEvent, from: number, n: number): number | null {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null
  const to = e.key === 'ArrowLeft' ? Math.max(0, from - 1)
    : e.key === 'ArrowRight' ? Math.min(n - 1, from + 1)
      : e.key === 'Home' ? 0
        : e.key === 'End' ? n - 1
          : null
  // Otherwise the page or the card scrolls under the chart, and the page's own keys act too (the Library steps files).
  if (to !== null) { e.preventDefault(); e.stopPropagation() }
  return to
}

/**
 * The keys over a chart whose marks each take focus (slices, stages): moves focus to the mark they name and returns its
 * name for the live region, or null for any other key.
 */
export function moveFocus(e: KeyboardEvent<SVGSVGElement>): string | null {
  const marks = [...e.currentTarget.querySelectorAll<SVGElement>('[tabindex]')]
  const to = keyedIndex(e, marks.indexOf(e.target as SVGElement), marks.length)
  if (to === null) return null
  marks[to].focus()
  return marks[to].getAttribute('aria-label')
}

/**
 * The live region for what a key moved to. Always drawn, empty until then: a region added along with its words isn't
 * read out. Left out of Save PNG, which would otherwise draw the words.
 */
export function Said({ text }: { text: string }) {
  return <span className="sr-only" aria-live="polite" aria-atomic="true" data-chart-said data-chart-skip>{text}</span>
}
