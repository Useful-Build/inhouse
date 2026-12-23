/** How far down the view the page being read has to have reached: a third, so a page counts once it fills most of it. */
const READING_LINE = 1 / 3

/**
 * The page (from 1) a scrolled PDF is on: the first at the start of the scroll and the last at its end, where short pages
 * share a screen and never cross the reading line, and between them the last one whose top is above that line. `tops`
 * are the pages' tops from the view's top, in order. Pages that all fit with no scroll are on the first.
 */
export function pageInView(tops: readonly number[], view: { scrollTop: number; clientHeight: number; scrollHeight: number }): number {
  // Zoomed, a view at either end can report a fraction of a pixel left.
  if (view.scrollTop <= 1) return 1
  if (view.scrollHeight - view.clientHeight - view.scrollTop <= 1) return tops.length
  return Math.max(1, tops.filter(top => top <= view.clientHeight * READING_LINE).length)
}
